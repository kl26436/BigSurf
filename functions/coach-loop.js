// Coach tool loop — functions/coach-loop.js
//
// Server-only (not mirrored). The one implementation of "call the model; when
// it stops for tool_use, run the tools, append the results, call again",
// shared by coachChatStream (index.js) and the AP-20 eval runner, so the eval
// exercises the production loop rather than a copy of it. The caller supplies
// `callRound` (streaming in production, buffered in the eval) and the
// executors (Admin SDK in production, the in-memory Firestore stand-in in the
// eval).

const { validateProposal, TOOL_STATUS } = require('./coach-tools');
const { plainWords } = require('./coach-words');

const MAX_TOOL_ROUNDS = 12;

/** This many words before a look-up is an answer, not "let me check". */
const ANSWER_WORDS = 40;
/** Cards that wait for the user's choice. After any other card, the coach may have more to do. */
const PLAN_CARDS = ['program_choices', 'plan_draft'];
const countWords = (text) => (String(text).match(/[A-Za-z0-9][^\s]*/g) || []).length;

/**
 * What's written before a look-up is already on their screen, and the model
 * tends to write its answer again afterwards. So the last look-up says so.
 */
function sayWhatsWritten(resultBlocks, fullText) {
    const words = countWords(fullText);
    const last = resultBlocks.at(-1);
    if (!words || !last || last.is_error) return;
    const payload = JSON.parse(last.content);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
    last.content = JSON.stringify({ ...payload, alreadyWritten: `The user can already read the ${words} words you've written this turn. Go on from there: no second opening, and don't repeat a reason, a question or an ending.` });
}

/**
 * On Opus 5.6 a longer note before a look-up isn't sent as text, so it never
 * reaches the screen, while the model may take it for read. Then it's told.
 */
function sayWhatsMissing(resultBlocks, blocks) {
    const last = resultBlocks.at(-1);
    if (!last || !blocks.some(b => b.type === 'thinking' && b.thinking?.trim())) return;
    const payload = JSON.parse(last.content);
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
    last.content = JSON.stringify({ ...payload, notOnTheirScreen: 'What you wrote just before this call was not shown to the user. Put whatever they need from it in your answer.' });
}

/**
 * The model's turn as it has to go back: unchanged. Only when another model took
 * over halfway do the first one's thinking and calls stay out (the marker stays).
 */
function asSentBack(blocks) {
    const at = blocks.findLastIndex(b => b.type === 'fallback');
    return at < 1 ? blocks : blocks.filter((b, i) => i >= at || b.type === 'text' || b.type === 'fallback');
}

const STOPPED = 'I can’t help with that one. Ask me something else about your training.';

/**
 * Prompt caching for chat threads: the FIRST user turn carries the big
 * training-context block and is resent verbatim every turn — mark it as a
 * cache breakpoint so the API caches everything up to and including it.
 * String content becomes a single text block; already-structured content is
 * passed through untouched.
 */
function withPromptCaching(messages) {
    return (messages || []).map((m, i) => {
        if (i === 0 && m.role === 'user' && typeof m.content === 'string') {
            return {
                role: 'user',
                content: [{ type: 'text', text: m.content, cache_control: { type: 'ephemeral' } }],
            };
        }
        return m;
    });
}

/**
 * Run one coach turn to completion.
 * @param {object} args
 * @param {(body: object, emittedTextBefore: boolean) => Promise<{blocks, stopReason, usage}>} args.callRound
 * @param {object} args.modeRequest - model/max_tokens/system/tools (coach-prompts.buildModeRequest)
 * @param {Array} args.messages - API messages (caching already applied)
 * @param {object} args.executors - makeToolExecutors(...) (incl. checkProposal)
 * @param {(ev: object) => void} [args.send] - client events: status / proposal / action_card / delta
 * @param {string} [args.said] - what the user wrote; a term they used themselves isn't swapped (coach-words.js)
 * @param {object} [args.trace] - mutated as the turn runs (rounds, stopReason, toolCalls) so a
 *   failure mid-turn still leaves a partial trace (AP-20a)
 * @returns {Promise<{fullText, usage, actionCards, proposals, rounds, stopReason, toolCalls}>}
 */
async function runCoachToolLoop({ callRound, modeRequest, messages, executors, send = () => {}, said = '', trace = {}, maxRounds = MAX_TOOL_ROUNDS }) {
    trace.toolCalls = trace.toolCalls || [];
    let msgs = messages;
    let fullText = '';
    const usage = { inputTokens: 0, outputTokens: 0 };
    const actionCards = [];
    const proposals = [];

    for (let round = 0; round < maxRounds; round++) {
        const roundResult = await callRound({ ...modeRequest, messages: msgs }, fullText.length > 0);

        const { stopReason } = roundResult;
        const blocks = asSentBack(roundResult.blocks);
        trace.rounds = round + 1;
        trace.stopReason = stopReason;
        usage.inputTokens += roundResult.usage?.inputTokens || 0;
        usage.outputTokens += roundResult.usage?.outputTokens || 0;
        const roundText = blocks.filter(b => b.type === 'text').map(b => b.text).join('');
        if (roundText) fullText += (fullText ? '\n\n' : '') + roundText;

        // A safety check stopped it, and so did the model that stood in. Never an empty answer.
        if (stopReason === 'refusal' && !fullText) {
            send({ type: 'delta', text: STOPPED });
            fullText = STOPPED;
        }
        if (stopReason !== 'tool_use') break;

        // Cap exhausted mid-task: say so instead of truncating silently
        // (live-tested failure: a batch archive died half-done, mutely).
        if (round === maxRounds - 1) {
            const note = '\n\n(I hit my action limit before finishing — say "continue" and I\'ll pick up where I left off.)';
            send({ type: 'delta', text: note });
            fullText += note;
            break;
        }

        const toolUses = blocks.filter(b => b.type === 'tool_use');
        if (toolUses.length === 0) break; // defensive — shouldn't happen
        const resultBlocks = [];
        for (const tu of toolUses) {
            // log_advice is deliberately silent — no status flicker.
            if (tu.name !== 'log_advice') send({ type: 'status', text: TOOL_STATUS[tu.name] || 'Working…' });
            let out;
            const t0 = Date.now();
            try {
                if (tu.name.startsWith('propose_')) {
                    // Proposals: validate + echo, ZERO I/O — the client
                    // applies them only on a user tap (the active workout
                    // is client-owned state; a server write would race
                    // the debounced auto-save).
                    // AP-18 — shape (pure) then data checks: the template
                    // exists, the load obeys the rules, the swap's
                    // equipment is at this gym. Nothing is echoed to the
                    // client unless both pass.
                    const v = validateProposal(tu.name, tu.input);
                    const checked = v.ok ? await executors.checkProposal(tu.name, v.proposal) : v;
                    if (v.ok && !checked.error) {
                        send({ type: 'proposal', proposal: checked.proposal });
                        proposals.push(checked.proposal);
                        out = { result: { proposed: true, proposal: checked.proposal } };
                    } else {
                        out = { error: checked.error };
                    }
                } else {
                    out = executors[tu.name]
                        ? await executors[tu.name](tu.input)
                        : { error: `Unknown tool: ${tu.name}` };
                }
            } catch (e) {
                // Real exception to the logs, a safe summary to the model.
                console.error(`❌ coach tool ${tu.name} failed:`, e);
                out = { error: { code: 'internal', message: 'The tool hit an internal error.', hint: 'Tell the user the action could not be completed; do not retry.' } };
            }
            // Every error reaches the model in ONE shape (AP-18).
            if (out.error && typeof out.error === 'string') out = { ...out, error: { code: 'invalid_input', message: out.error } };
            trace.toolCalls.push({
                round: trace.rounds, name: tu.name, input: tu.input,
                output: out.error ? { error: out.error } : (out.result ?? out),
                isError: !!out.error, ms: Date.now() - t0,
            });
            if (out.actionCard) {
                send({ type: 'action_card', card: out.actionCard });
                actionCards.push(out.actionCard);
            }
            const payload = out.error ? { error: out.error } : (out.result ?? out);
            resultBlocks.push({
                type: 'tool_result',
                tool_use_id: tu.id,
                content: JSON.stringify(payload),
                is_error: !!out.error,
            });
        }
        // The plan cards are up, the answer is written, and all that was left was a
        // note to self: another round would only end the answer twice.
        const onlyNoted = toolUses.every(tu => tu.name === 'remember_fact') && resultBlocks.every(b => !b.is_error);
        if (onlyNoted && PLAN_CARDS.includes(actionCards.at(-1)?.kind) && countWords(roundText) >= ANSWER_WORDS) {
            trace.stopReason = 'answered';
            break;
        }
        sayWhatsWritten(resultBlocks, fullText);
        sayWhatsMissing(resultBlocks, blocks);
        // Pass the assistant turn back VERBATIM (incl. thinking blocks with
        // signatures, empty ones too): on Opus 5.6 any edit to what came before
        // one is refused, so messages are only ever added.
        msgs = [...msgs, { role: 'assistant', content: blocks }, { role: 'user', content: resultBlocks }];
    }

    // What's saved and resent is what they read: plain words, like the stream.
    const { text, swapped } = plainWords(fullText, { said });
    if (swapped.length) { trace.swapped = swapped; console.log(`coach words swapped: ${swapped.join(', ')}`); }
    return { fullText: text, swapped, usage, actionCards, proposals, rounds: trace.rounds || 0, stopReason: trace.stopReason || null, toolCalls: trace.toolCalls };
}

module.exports = { withPromptCaching, runCoachToolLoop, MAX_TOOL_ROUNDS };
