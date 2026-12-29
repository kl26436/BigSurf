// Prints the words in a screenshot, for the check in .github/workflows/iphone.yml.
import Foundation
import Vision

let request = VNRecognizeTextRequest()
try VNImageRequestHandler(url: URL(fileURLWithPath: CommandLine.arguments[1])).perform([request])
for line in request.results ?? [] {
    if let words = line.topCandidates(1).first?.string { print(words) }
}
