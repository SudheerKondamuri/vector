import { useContext, useEffect, useRef, useState } from "react";
import { changed, fieldsOf, lasting, recordOf, recordsOf, runsCommands, schemaOf, textsOf, type Need, type Settings } from "@/lib/app-data/writing";
import { Frozen, Pick } from "../../ui/kit";
import { addFile } from "./files";
import { Drop, Either, Figure, FromDisk, Lines, More, Setting, Several, Word } from "./fields";
import type { Part } from "./work";

/** What Vector has to know for a check, as the rest of the sentence that says who checks. */

const word = (value: unknown) => typeof value === "string" ? value : "", number = (value: unknown) => typeof value === "number" ? value : undefined;
/** The seconds after which a check stops. */
const STOPS = [30, 60, 120, 300, 600, 1200, 1800], SHORT = [10, 30, 60, 120];
const stops = (usual: number[], now: number) => Object.fromEntries([...new Set([...usual, now])].map(each => [each, each % 60 ? `${each} seconds` : lasting(each / 60)]));
const JAVASCRIPT = /\.[cm]?js$/, PACKED = /\.(tar|tar\.gz|tgz)$/i;

/** A file that a check reads: one that is there already, or another one from this computer. Only the checks get what comes in here. */
function Give({ part, id, label, value, none, onFile }: { part: Part; id?: string; label: string; value: string; /** What it means that there is none, if there may be none. */ none?: string; onFile: (name: string | undefined) => void }) {
  const inputs = part.sheet.task?.inputs ?? [], known = inputs.some(item => item.name === value), names = inputs.map(item => item.name), still = useContext(Frozen);
  if (still) return value ? <code>{value}</code> : <>{none}</>;
  return <span className="give">{(names.length > 0 || none) && <><Pick id={id} label={label} value={value} options={{ "": none ?? "choose a file", ...(value && !known ? { [value]: `${value} (not there)` } : {}), ...Object.fromEntries(names.map(name => [name, name])) }} onChange={name => onFile(name || undefined)} /> or </>}
    <FromDisk id={names.length || none ? undefined : id} onFiles={([file]) => { void addFile(part.keeper, file, true).then(name => { if (name) onFile(name); }); }}>{names.length || none ? "another file" : "choose the file"}</FromDisk></span>;
}
/** Which of the files belong to a check. `keep`: only the checks get what comes in here. */
function Which({ part, id, label, value, names, keep, onList }: { part: Part; id?: string; label: string; value: string[]; names: string[]; keep?: boolean; onList: (names: string[]) => void }) {
  const all = [...new Set([...names, ...value])];
  if (useContext(Frozen)) return <>{value.join(", ")}</>;
  return <span className="which" role="group" aria-label={label}>{all.map((name, at) => <label key={name}><input id={at ? undefined : id} type="checkbox" checked={value.includes(name)} onChange={event => onList(event.target.checked ? [...value, name] : value.filter(each => each !== name))} /><code>{name}</code></label>)}
    {keep !== undefined && <FromDisk id={all.length ? undefined : id} many onFiles={async files => { const added: string[] = []; for (const file of files) { const name = await addFile(part.keeper, file, keep); if (name) added.push(name); } if (added.length) onList([...new Set([...value, ...added])]); }}>{all.length ? "Add a file" : "Choose the files"}</FromDisk>}</span>;
}

/** Settings as data, for whoever knows them by heart or copies them from somewhere. What is not JSON yet is kept as it is. */
function AsData({ id, label, value, note, onValue }: { id?: string; label: string; value: unknown; note?: string; onValue: (value: unknown) => void }) {
  const now = typeof value === "string" ? value : JSON.stringify(value ?? {}, null, 2), [text, setText] = useState(now), typing = useRef(false);
  useEffect(() => { if (!typing.current) setText(now); }, [now]);
  const wrong = (() => { try { JSON.parse(text); return false; } catch { return true; } })();
  return <div className="as-data"><textarea id={id} aria-label={label} aria-invalid={wrong || undefined} value={text} rows={Math.min(22, Math.max(6, text.split("\n").length + 1))} spellCheck={false} autoCapitalize="off" onFocus={() => { typing.current = true; }} onBlur={() => { typing.current = false; /* The text stays as it was typed. If it changed its height now, the button that somebody is just pressing would move away. */ }}
    onChange={event => { setText(event.target.value); try { onValue(JSON.parse(event.target.value)); } catch { onValue(event.target.value); } }} />{(wrong || note) && <p>{wrong ? "This is not valid JSON yet." : note}</p>}</div>;
}

const KIND = { string: "a text", integer: "a whole number", number: "a number", boolean: "true or false", date: "a date, like 2027-03-28" } as const;
const SUMS = { count: "how many entries it has", sum: "the sum", mean: "the average", min: "the lowest value", max: "the highest value", value: "one value" } as const;

export function CheckSettings({ part, need, format }: { part: Part; need: Need; format: string | undefined }) {
  const id = `w-need-${need.id}-set`, { method } = need, still = useContext(Frozen), [data, setData] = useState(false), config = recordOf(need.config), inputs = part.sheet.task?.inputs ?? [], names = inputs.map(item => item.name), changes = format === "change-set";
  const put = (make: (now: unknown) => unknown) => part.keeper.change(from => ({ ...from, criteria: (from.criteria ?? []).map(item => item.id === need.id ? { ...item, config: make(item.config) } : item) }));
  const set = (change: Settings) => put(now => changed(recordOf(now), change));
  /** Changes one entry of a list in the settings. */
  const each = (key: string, at: number, change: Settings | null) => put(now => { const all = recordOf(now), rows = recordsOf(all[key]); return changed(all, { [key]: change ? rows.map((row, index) => index === at ? changed(row, change) : row) : rows.filter((_, index) => index !== at) }); });
  const more = (key: string, row: Settings) => put(now => { const all = recordOf(now); return { ...all, [key]: [...recordsOf(all[key]), row] }; });
  if (method === "sponsor-review@1" || need.config === undefined) return <>.</>;
  const asData = !still && <button type="button" className="inline" onClick={() => setData(!data)}>{data ? "Back to the text" : "Write it as data"}</button>;
  if (data || typeof need.config === "string") return <>, with these settings:<AsData id={id} label="The settings as JSON" value={need.config} onValue={value => put(() => value)} />{typeof need.config !== "string" && asData}</>;

  const between = (low: string, high: string, unit: string, whole = false) => <>at least <Figure whole={whole} label={`The lowest ${unit}`} value={number(config[low])} placeholder="any" onValue={value => set({ [low]: value })} /> and at most <Figure whole={whole} label={`The highest ${unit}`} value={number(config[high])} placeholder="any" onValue={value => set({ [high]: value })} /></>;
  const order = <Setting name="The order"><Either label="The order" value={config.ignoreOrder !== true} yes="counts" no="does not matter" onValue={counts => set({ ignoreOrder: counts ? undefined : true })} /></Setting>;
  const share = number(config.relativeTolerance), near = <Setting name="Numbers">may differ by <Figure label="By how much a number may differ" least={0} value={number(config.absoluteTolerance)} placeholder="0" onValue={absoluteTolerance => set({ absoluteTolerance })} /> or <Figure label="By how many percent a number may differ" least={0} most={100} value={share === undefined ? undefined : Number((share * 100).toPrecision(10))} placeholder="0" onValue={value => set({ relativeTolerance: value === undefined ? undefined : Number((value / 100).toPrecision(12)) })} /> percent</Setting>;
  const rooms = (now: unknown) => Object.fromEntries([...new Set([...part.environments, word(now)])].filter(Boolean).map(name => [name, part.environments.includes(name) || !part.environments.length ? name : `${name} (not possible here)`]));
  const time = (usual: number[]) => { const now = number(config.timeoutSeconds) ?? usual[0]; return <Pick label="It stops after" value={now} options={stops(usual, now)} onChange={timeoutSeconds => set({ timeoutSeconds })} />; };
  const guarded = <Setting name="Nobody changes"><Lines label="Files and folders that nobody may change, one on each line" value={config.protected} placeholder={"test\npackage.json"} onList={value => set({ protected: value })} /></Setting>;
  const packs = part.sheet.task?.materials.filter(item => item.kind === "file" && PACKED.test(item.name)).map(item => item.name) ?? [], packed = textsOf(config.dependencies);
  const packages = <Setting name="Unpacked first">{packs.length || packed.length ? <Which part={part} label="Packages that are unpacked first" value={packed} names={packs} onList={dependencies => set({ dependencies })} /> : <>Nothing. There is no network, so packages have to come along: add them to the files as one archive.</>}</Setting>;

  if (method === "document-structure@1") return <>: at least <Figure id={id} whole least={0} label="The fewest words" value={number(config.minWords)} placeholder="300" onValue={minWords => set({ minWords })} /> and at most <Figure whole least={0} label="The most words" value={number(config.maxWords)} placeholder="600" onValue={maxWords => set({ maxWords })} /> words.
    {(format === "markdown" || textsOf(config.requiredHeadings).length > 0) && !(still && !textsOf(config.requiredHeadings).length) && <Setting name="Its headings"><Lines mono={false} label="Headings that it needs, one on each line" value={config.requiredHeadings} placeholder={"none, or one on each line"} onList={requiredHeadings => set({ requiredHeadings })} /></Setting>}</>;

  if (method === "json-schema@1") {
    const fields = fieldsOf(config.schema), whole = <AsData id={fields ? undefined : id} label="The JSON Schema" value={config.schema} note="Types, required fields, lengths, ranges and allowed values work. References and patterns do not." onValue={schema => set({ schema })} />;
    return fields ? <>. It is <Pick label="How many records" value={fields.many ? "many" : "one"} options={{ one: "one record", many: "a list of records" }} onChange={next => set({ schema: schemaOf({ ...fields, many: next === "many" }) })} />, and {fields.many ? "each of them needs" : "it needs"} the fields <Several id={id} mono wide={20} label="The fields that it needs" value={fields.names} placeholder="customer, orders, total" onList={next => set({ schema: schemaOf({ ...fields, names: next }) })} />.
      <More title="Say more about the form">{whole}</More></> : <>, by this JSON Schema:{still ? <pre tabIndex={0} aria-label="The JSON Schema">{JSON.stringify(config.schema, null, 2)}</pre> : <>{whole}<button type="button" className="inline" onClick={() => set({ schema: schemaOf({ many: false, names: textsOf(recordOf(config.schema).required) }) })}>Only name the fields</button></>}</>;
  }

  if (method === "csv-schema@1") {
    const columns = recordsOf(config.columns);
    return <>. These are its columns:
      <ul className="columns">{columns.map((column, at) => { const type = word(column.type) as keyof typeof KIND, put = (change: Settings) => each("columns", at, change); return <li key={at}>
        <Word id={at ? undefined : id} mono wide={7} label={`Name of column ${at + 1}`} value={word(column.name)} placeholder="customer" onText={name => put({ name })} /> is <Pick label={`Kind of column ${at + 1}`} value={type} options={KIND} onChange={next => put({ type: next, ...(["integer", "number"].includes(next) ? {} : { minimum: undefined, maximum: undefined }), ...(next === "string" ? {} : { enum: undefined }) })} />
        {["integer", "number"].includes(type) && <> from <Figure label="The lowest value" value={number(column.minimum)} placeholder="any" onValue={minimum => put({ minimum })} /> to <Figure label="The highest value" value={number(column.maximum)} placeholder="any" onValue={maximum => put({ maximum })} /></>}
        {type === "string" && <>, one of <Several label="Allowed values" wide={3} value={textsOf(column.enum)} placeholder="any" onList={allowed => put({ enum: allowed })} /></>}, <Either label="Empty values" value={column.required !== false} yes="never empty" no="may be empty" onValue={full => put({ required: full ? undefined : false })} />, <Either label="Repeated values" value={column.unique === true} yes="each only once" no="may repeat" onValue={once => put({ unique: once || undefined })} />.
        <Drop label={`Remove column ${at + 1}`} onClick={() => each("columns", at, null)} /></li>; })}</ul>
      {!still && <p><button id={columns.length ? undefined : id} type="button" className="inline" onClick={() => more("columns", { name: "", type: "string" })}>{columns.length ? "Another column" : "Name the first column"}</button></p>}
      <Setting name="Its rows">{between("minRows", "maxRows", "number of rows", true)}, without the first line</Setting>
      <Setting name="Other columns"><Either label="Other columns" value={config.allowExtraColumns === true} yes="are allowed" no="are not allowed" onValue={allowed => set({ allowExtraColumns: allowed || undefined })} /></Setting></>;
  }

  if (method === "output-match@1") { const file = inputs.find(item => item.name === config.expected); return <>: <Give part={part} id={id} label="The right answer" value={word(config.expected)} onFile={expected => set({ expected })} />. {!file || file.visibility === "hidden" ? "Nobody else sees it." : <strong>Everybody who can open the files sees it too.</strong>}
    <More title="More about comparing">{order}{format === "text" ? <Setting name="Spaces"><Either label="Spaces at the start and the end of a line" value={config.trimWhitespace === false} yes="at the start and the end of a line count" no="at the start and the end of a line do not count" onValue={count => set({ trimWhitespace: count ? false : undefined })} /></Setting> : near}</More></>; }

  if (method === "numeric-metric@1") { const what = word(config.aggregate) as keyof typeof SUMS, field = word(config.field); return <>: <Pick id={id} label="What is measured" value={what} options={SUMS} onChange={aggregate => set({ aggregate })} />{(what !== "count" || field) && <> {format === "csv" ? "in the column" : "of the field"} <Word mono wide={6} label="The field that is measured" value={field} placeholder="amount" onText={next => set({ field: next })} /></>}{format !== "csv" && <> in <Word mono wide={8} label="Where it is in the data" value={word(config.pointer)} placeholder="/results" onText={pointer => set({ pointer })} /></>}. It is {between("minimum", "maximum", "result")}.</>; }

  if (method === "patch-applies@1" || method === "node-test@1") { const files = textsOf(config.files), tests = textsOf(config.tests); return <>. The patch changes some of these files:
    <Setting name="Files"><Which part={part} id={id} label="Files that the patch is for" value={files} names={names} keep={false} onList={next => set({ files: next, ...(method === "node-test@1" ? { tests: tests.filter(name => next.includes(name)) } : {}) })} /></Setting>
    {method === "node-test@1" && <><Setting name="Have to pass">{files.some(name => JAVASCRIPT.test(name)) ? <Which part={part} label="Tests that have to pass" value={tests} names={files.filter(name => JAVASCRIPT.test(name))} onList={next => set({ tests: next })} /> : <>First choose the test files above.</>}</Setting><Setting name="It stops after">{time(SHORT)}</Setting></>}</>; }

  if (!runsCommands(method)) return <>.</>;
  const where = <Setting name="It runs in"><Pick label="Where it runs" value={word(config.environment)} options={rooms(config.environment)} onChange={environment => set({ environment })} /> for up to {time(STOPS)}</Setting>;

  if (method === "repository-tests@1") return <> with these commands:
    <Setting name="Commands"><Lines id={id} label="Commands, one on each line" value={config.commands} placeholder="npm test" onList={commands => set({ commands })} /><small>One after the other, in the top folder. Each of them has to succeed.</small></Setting>
    {guarded}{where}
    <More title="More about the tests">
      <Setting name="Added later"><ul className="columns">{recordsOf(config.tests).map((test, at) => <li key={at}><Give part={part} label={`Test file ${at + 1}`} value={word(test.input)} onFile={input => each("tests", at, { input: input ?? "" })} /> as <Word mono wide={16} label={`Where test file ${at + 1} belongs`} value={word(test.path)} placeholder="test/hidden.test.js" onText={path => each("tests", at, { path })} /><Drop label={`Remove test file ${at + 1}`} onClick={() => each("tests", at, null)} /></li>)}</ul>
        <button type="button" className="inline" onClick={() => more("tests", { input: "", path: "" })}>Add a test file</button><small>It takes the place of whatever a delivery has there. Delivered code runs beside it and could read it.</small></Setting>
      {packages}<p>{asData}</p></More></>;

  if (method === "program-output@1") { const cases = recordsOf(config.cases); return <>.
    <Setting name="It runs"><ol className="columns">{cases.map((item, at) => <li key={at}><Word id={at ? undefined : id} mono wide={12} label={`Command of case ${at + 1}`} value={word(item.command)} placeholder={word(config.environment) === "node" ? "node main.js" : "python main.py"} onText={command => each("cases", at, { command })} /> with <Give part={part} label={`Input of case ${at + 1}`} value={word(item.stdin)} none="no input" onFile={stdin => each("cases", at, { stdin })} />, and prints what is in <Give part={part} label={`Right output of case ${at + 1}`} value={word(item.expected)} onFile={expected => each("cases", at, { expected: expected ?? "" })} />.{cases.length > 1 && <Drop label={`Remove case ${at + 1}`} onClick={() => each("cases", at, null)} />}</li>)}</ol>
      {!still && <button type="button" className="inline" onClick={() => more("cases", { command: "", expected: "" })}>Another case</button>}<small>Delivered code never sees the right output.</small></Setting>
    <Setting name="Compared as"><Pick label="Compared as" value={word(config.format) || "text"} options={{ json: "data, in JSON", csv: "rows, in CSV", text: "plain text" }} onChange={next => set({ format: next, ...(next === "text" ? { ignoreOrder: undefined, absoluteTolerance: undefined } : {}) })} /></Setting>
    {word(config.format) !== "text" && config.format !== undefined && <>{order}<Setting name="Numbers">may differ by <Figure label="By how much a number may differ" least={0} value={number(config.absoluteTolerance)} placeholder="0" onValue={absoluteTolerance => set({ absoluteTolerance })} /></Setting></>}
    {where}{guarded}
    <More title="More about running it"><Setting name="Built with"><Word mono wide={13} label="Command that builds it" value={word(config.build)} placeholder="npm run build" onText={build => set({ build })} /></Setting>{packages}<p>{asData}</p></More></>; }

  const python = (name: unknown) => word(name) !== "node", run = recordOf(config.run), scorer = recordOf(config.scorer), tool = (change: Settings) => put(now => { const all = recordOf(now); return { ...all, scorer: { files: [], ...changed(recordOf(all.scorer), change) } }; });
  return <>.
    {changes && <Setting name="It runs"><Word id={id} mono wide={14} label="The command that runs the delivered program" value={word(run.command)} placeholder={python(config.environment) ? "python -m solver" : "node solver.js"} onText={command => set({ run: { ...run, command } })} /> with <Give part={part} label="Its input" value={word(run.stdin)} none="no input" onFile={stdin => set({ run: changed({ ...run, command: word(run.command) }, { stdin }) })} /></Setting>}
    <Setting name="Measured with"><Word id={changes ? undefined : id} mono wide={18} label="The command that measures" value={word(scorer.command)} placeholder={python(scorer.environment ?? config.environment) ? "python score.py output" : "node score.js output"} onText={command => tool({ command })} /><small>{changes ? "What it printed" : "The delivered file"} is the file <code>output</code> there. The last line that your program prints is the score. If it ends with 1, the work is refused.</small></Setting>
    <Setting name="Your program"><Which part={part} label="Files of the program that measures" value={textsOf(scorer.files)} names={names} keep onList={files => tool({ files })} /></Setting>
    <Setting name="It accepts"><Give part={part} label="An example that your program accepts" value={word(scorer.example)} onFile={example => tool({ example })} /><small>An example that gets a score. It shows whose fault it is when your program breaks.</small></Setting>
    <Setting name="A good score">is {between("minimum", "maximum", "score")}</Setting>
    {where}{changes && guarded}
    <More title="More about measuring">{part.environments.length > 1 && <Setting name="Your program">runs in <Pick label="Where your program runs" value={word(scorer.environment) || word(config.environment)} options={rooms(scorer.environment ?? config.environment)} onChange={environment => tool({ environment })} /></Setting>}{changes && packages}<p>{asData}</p></More></>;
}
