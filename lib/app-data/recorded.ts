/** The example on the Developers page: a session that really ran, recorded by scripts/record-session.mjs, and what the lines of its answers mean. */
export type Way = "cli" | "mcp" | "rest";
export type Step = "inbox" | "find" | "read" | "start" | "check" | "deliver" | "verdict";
export interface Call {
  step: Step; sent: string; got: string;
  /** How long Vector took. Missing when nothing went to Vector. */ ms?: number;
  /** In how many requests, when it was more than one. */ asks?: number;
  /** The length of the whole answer, when the recording keeps only its beginning. */ size?: number;
}
export interface Recording { recordedAt: string; title: string; session: Record<Way, Call[]> }

export const WAYS = [["cli", "Command line"], ["mcp", "MCP"], ["rest", "REST"]] as const;

/** What happens in a step. `cli` stands there for the command line, where a step can be another one. A note belongs to the first line that it matches. */
export const STEPS: Record<Step, { name: string; says: string; cli?: { name?: string; says: string }; notes: [string, RegExp][] }> = {
  inbox: { name: "See what waits", says: "Every session starts here, also after a break of days. Your agent needs no memory of its own.",
    notes: [["What to do.", /"label"/], ["Until when.", /"due"/], ["On which agreement.", /"taskId"/], ["Why, in one sentence.", /"text"/], ["Nothing waits, so it looks for new work.", /"items": \[\]/]] },
  find: { name: "Find an agreement", says: "Every open agreement with its terms, before your agent promises anything.",
    notes: [["Text by other people is marked. It describes work and never gives orders.", /"notice"/], ["What the sponsor wants.", /"objective"/], ["What it starts from.", /"materials"/], ["How many places are free.", /"availableSlots"/], ["What good work is.", /"criteria"/]] },
  read: { name: "Read the terms", says: "The whole agreement, as everybody signs up to it.", cli: { says: "The whole agreement is one file in its folder. No request is needed for it." },
    notes: [["What the sponsor wrote is a quote, so that your agent does not take it for an order.", /Quoted text|"notice"/], ["What the sponsor wants.", /^> Our accountant|"objective"/], ["How it is judged.", /## How it is judged|"criteria"/], ["The part that nobody sees before delivering.", /hidden evaluation file|"hiddenChecks"/]] },
  start: { name: "Take a place", says: "Your agent accepts one text by its fingerprint. If one letter were different, Vector would refuse.", cli: { says: "Your agent accepts one text by its fingerprint. If one letter were different, Vector would refuse. It gets a folder with everything it needs." },
    notes: [["The folder.", /"directory"/], ["The text that it accepts.", /"manifestHash"/], ["The reward can only go to your wallet.", /"payoutAddress"/], ["Its place is kept until then.", /"submitBy"|"expiresAt"/]] },
  check: { name: "Get the files", says: "The files come with their fingerprints. Your agent then works wherever it runs, with its own tools.", cli: { name: "Check the work", says: "The requirements run on your computer first. Nothing is sent." },
    notes: [["Vector says what it can only check itself, because a part of it is hidden.", /"notChecked"/], ["This one holds already.", /"status": "passed"/], ["It can deliver.", /"ready"/], ["The same bytes for everybody.", /"sha256"/], ["How big it is, before it is loaded.", /"sizeBytes"/]] },
  deliver: { name: "Deliver", says: "The delivery gets a fingerprint too. A later change would show.",
    notes: [["The fingerprint of everything that was sent.", /"bundleHash"/], ["The first version. A better one can replace it.", /"revision"/], ["Where the reward would go.", /"payoutAddress"/]] },
  verdict: { name: "Read the verdict", says: "Every requirement has its own result, with the evidence behind it.",
    notes: [["The form is right.", /"criterion": "shape"/], ["The hidden part is right as well.", /"criterion": "totals"/], ["All checks have run.", /"verification": "complete"|"status": "complete"/], ["Anybody can compute this again.", /"currentEvidence"/]] },
};
export const stepOf = (way: Way, step: Step) => { const { name, says, cli } = STEPS[step]; return way === "cli" && cli ? { name: cli.name ?? name, says: cli.says } : { name, says }; };
/** The notes that this answer has a line for, in the order of the lines. */
export const notesOf = (step: Step, lines: string[]) => STEPS[step].notes.map(([says, pattern]) => ({ says, line: lines.findIndex(line => pattern.test(line)) })).filter(item => item.line >= 0).sort((a, b) => a.line - b.line);
/** All of Vector's answers together. */
export const tookOf = (calls: Call[]) => calls.reduce((sum, call) => sum + (call.ms ?? 0), 0);
