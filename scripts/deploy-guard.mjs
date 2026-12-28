// Runs before every deploy (firebase.json predeploy). Stops one that would change
// the live app by accident: live only goes through scripts/deploy-live.mjs.
// The Firebase CLI says which project it's about to change in GCLOUD_PROJECT.
import { execSync } from 'node:child_process';
import { LIVE, ROOT, testProject } from './lib/projects.mjs';
import { whyNotDeploy } from './lib/deploy-rules.mjs';

const goAhead = process.env.BIGSURF_LIVE_COMMIT || '';
const why = whyNotDeploy({
    project: process.env.GCLOUD_PROJECT || '',
    target: process.argv[2] || '',
    live: LIVE,
    test: testProject(),
    goAhead,
    head: goAhead ? execSync('git rev-parse HEAD', { cwd: ROOT, encoding: 'utf8' }).trim() : '',
});
if (why) {
    console.error(`\n✘ Stopped, nothing was deployed. ${why}\n`);
    process.exit(1);
}
