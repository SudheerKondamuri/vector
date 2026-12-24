/**
 * A mail server for the disposable local stack. It accepts what Vector's worker sends and keeps it instead of delivering it, so that
 * somebody who tries the application, or a check, can open the links. It listens on this machine only and speaks just enough SMTP.
 */
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";

/** The text of a message as nodemailer writes it: headers, an empty line, and one plain part. */
function read(source) {
  const [head, ...rest] = source.split("\r\n\r\n");
  const headers = Object.fromEntries(head.replace(/\r\n[ \t]+/g, " ").split("\r\n").map(line => [line.slice(0, line.indexOf(":")).toLowerCase(), line.slice(line.indexOf(":") + 1).trim()]));
  const body = rest.join("\r\n\r\n");
  const encoding = headers["content-transfer-encoding"]?.toLowerCase();
  const text = encoding === "base64" ? Buffer.from(body, "base64").toString("utf8")
    : encoding === "quoted-printable" ? Buffer.from(body.replace(/=\r\n/g, "").replace(/=([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16))), "latin1").toString("utf8") : body;
  return { subject: headers.subject ?? "", text: text.replace(/\r\n/g, "\n").trim() };
}

export async function openMailbox(onMessage = () => {}) {
  const [user, password] = ["vector", randomBytes(16).toString("hex")];
  const messages = [];
  const server = createServer(socket => {
    let buffer = "", step = "command", to = [], signedIn = false;
    const say = line => socket.write(`${line}\r\n`);
    const signIn = line => {
      const [, name, secret] = Buffer.from(line, "base64").toString("utf8").split("\0");
      signedIn = name === user && secret === password;
      say(signedIn ? "235 ok" : "535 wrong user or password");
      step = "command";
    };
    const command = line => {
      const word = line.slice(0, 4).toUpperCase();
      if (word === "EHLO") { say("250-mailbox"); say("250 AUTH PLAIN"); }
      else if (word === "AUTH") { const given = line.split(" ")[2]; if (given) signIn(given); else { step = "sign-in"; say("334 "); } }
      else if (word === "QUIT") { say("221 bye"); socket.end(); }
      else if (!signedIn && ["MAIL", "RCPT", "DATA"].includes(word)) say("530 sign in first");
      else if (word === "RCPT") { to.push(/<([^>]*)>/.exec(line)?.[1] ?? ""); say("250 ok"); }
      else if (word === "DATA") { step = "message"; say("354 go on"); }
      else say("250 ok");
    };
    socket.setEncoding("latin1");
    socket.on("error", () => {});
    socket.on("data", chunk => {
      buffer += chunk;
      for (;;) {
        const end = buffer.indexOf(step === "message" ? "\r\n.\r\n" : "\r\n");
        if (end < 0) return;
        const part = buffer.slice(0, end);
        buffer = buffer.slice(end + (step === "message" ? 5 : 2));
        if (step === "message") {
          const message = { to, at: new Date(), ...read(part.replace(/\r\n\.\./g, "\r\n.")) };
          messages.push(message);
          onMessage(message);
          [step, to] = ["command", []];
          say("250 kept");
        } else if (step === "sign-in") signIn(part);
        else command(part);
      }
    });
    say("220 mailbox");
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return {
    /** The settings that make Vector use it. */
    settings: { EMAIL_PROVIDER: "smtp", EMAIL_FROM: "Vector <no-reply@example.test>", SMTP_HOST: "127.0.0.1", SMTP_PORT: String(server.address().port), SMTP_USER: user, SMTP_PASSWORD: password },
    messages,
    /** The newest message to `address` whose subject matches, as soon as there is one. */
    async next(address, subject, seconds = 60) {
      for (let waited = 0; waited < seconds * 5; waited++) {
        const at = messages.findLastIndex(message => message.to.includes(address) && subject.test(message.subject));
        if (at >= 0) return messages.splice(at, 1)[0];
        await new Promise(done => setTimeout(done, 200));
      }
      throw new Error(`No email to ${address} with a subject like ${subject}.`);
    },
    close: () => new Promise(resolve => server.close(() => resolve())),
  };
}
/** The first link in a message. */
export const linkIn = message => /https?:\/\/\S+/.exec(message.text)?.[0] ?? null;
