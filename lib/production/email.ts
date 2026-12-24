/** Sends the emails that wait in `vector_outbox`. The worker calls this, so a slow or absent mail server never holds up a request. */
import nodemailer from "nodemailer";
import type { Pool } from "pg";
import type { OutboxMessage } from "../pilot-server/store.ts";
import { openOutboxPayload } from "../pilot-server/auth.ts";

type Email = { subject: string; text: string };

const RECOVER = "reset your password: choose “Forgot password” where you sign in. That also signs everybody out";

const TEMPLATES: Record<OutboxMessage["type"], (payload: Record<string, string>) => Email> = {
  invitation: ({ url, inviter }) => ({ subject: "Your Vector invitation", text: `You were invited to Vector by ${inviter || "a workspace sponsor"}. Open this link to create your account:\n\n${url}\n\nThis invitation expires in seven days.` }),
  "password-reset": ({ url }) => ({ subject: "Reset your Vector password", text: `Use this link to reset your Vector password:\n\n${url}\n\nIt works for one hour. If you did not request this, you can ignore this message.` }),
  "email-verification": ({ url }) => ({ subject: "Verify your Vector email", text: `Somebody created a Vector account with this email address. If it was you, confirm it here:\n\n${url}\n\nThe link works for one hour. If it was not you, do not open it. Without it the account cannot do anything.` }),
  "wallet-change": ({ url, address, replaces, from }) => from
    ? { subject: "Your Vector wallet is being replaced", text: `Somebody who knows your password asked to replace the wallet of your Vector account.\n\nNew wallet: ${address}\nOld wallet: ${replaces}\nFrom: ${from}\n\nIf this was you, there is nothing to do. Agreements you made before keep the old wallet.\n\nIf this was not you, ${RECOVER} and stops the change.\n\n${url}` }
    : { subject: "Your Vector wallet was replaced", text: `Your Vector account now uses the wallet ${address}. It replaced ${replaces}, and both wallets signed.\n\nAgreements you made before keep the old wallet: rewards and refunds still go to it, and signatures still need it.\n\nIf this was not you, somebody has the key of your old wallet. Move what is in it to a safe place, and ${RECOVER}.\n\n${url}` },
};

async function send({ type, recipient, payload }: { type: OutboxMessage["type"]; recipient: string; payload: string }): Promise<void> {
  const provider = process.env.EMAIL_PROVIDER || "log";
  if (provider === "log") {
    process.stdout.write(JSON.stringify({ event: "email-delivery-simulated", type, to: recipient }) + "\n");
    return;
  }
  if (provider !== "smtp") throw new Error("EMAIL_PROVIDER must be smtp or log");
  const { SMTP_HOST: host, SMTP_USER: user, SMTP_PASSWORD: password, EMAIL_FROM: from } = process.env;
  const port = Number(process.env.SMTP_PORT || 587);
  if (!host || !Number.isInteger(port) || !user || !password || !from) throw new Error("SMTP email configuration is incomplete");
  const contents = openOutboxPayload(payload);
  if (!contents.url) throw new Error("Email payload has no action URL");
  // Links in these emails open accounts, so they never travel unencrypted, except on this machine.
  const local = ["localhost", "127.0.0.1", "::1"].includes(host);
  await nodemailer.createTransport({ host, port, secure: port === 465, requireTLS: !local, auth: { user, pass: password } }).sendMail({ from, to: recipient, ...TEMPLATES[type](contents) });
}

/**
 * Sends the oldest email that waits. False if none does. After a failure it waits two minutes, then four, and so on up to an hour, ten
 * times in all. Links for one hour are not sent once they have ended.
 */
export async function sendNextEmail(pool: Pool): Promise<boolean> {
  const { rows: [message] } = await pool.query<{ id: string; type: OutboxMessage["type"]; recipient: string; payload: string }>(`UPDATE vector_outbox
    SET claimed_at = clock_timestamp(), attempts = attempts + 1, error_message = NULL WHERE id = (SELECT id FROM vector_outbox
      WHERE sent_at IS NULL AND attempts < 10 AND (claimed_at IS NULL OR claimed_at < clock_timestamp() - make_interval(mins => least(60, 1 << attempts)))
        AND (type NOT IN ('email-verification', 'password-reset') OR created_at > clock_timestamp() - interval '1 hour')
      ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING id, type, recipient, payload`);
  if (!message) return false;
  const problem = await send(message).then(() => null, (error: unknown) => (error instanceof Error ? error.message : "Email delivery failed").slice(0, 4000));
  if (problem === null) await pool.query("UPDATE vector_outbox SET sent_at = clock_timestamp() WHERE id = $1", [message.id]);
  else await pool.query("UPDATE vector_outbox SET error_message = $2 WHERE id = $1", [message.id, problem]);
  return true;
}
