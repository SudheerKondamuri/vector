/**
 * Compile-time check, run by `npm run typecheck`: every field that the application's types promise is one the server
 * sends. The pages read JSON, so a promise nobody keeps is otherwise found by whoever presses the button.
 * An error names the missing fields.
 */
import type { vectorApi } from "../../lib/app-data/client";
import type * as appointments from "../../lib/competitive/appointments";
import type * as browse from "../../lib/competitive/browse";
import type * as inbox from "../../lib/competitive/inbox";
import type * as ledger from "../../lib/competitive/ledger";
import type * as marketplace from "../../lib/competitive/marketplace";
import type * as notifications from "../../lib/competitive/notifications";
import type * as operations from "../../lib/competitive/operations";
import type * as proposals from "../../lib/competitive/proposals";
import type * as review from "../../lib/competitive/review";
import type * as service from "../../lib/competitive/service";
import type * as settlement from "../../lib/competitive/settlement";
import type * as setup from "../../lib/competitive/setup";
import type * as submissions from "../../lib/competitive/submissions";
import type * as wallet from "../../lib/competitive/wallet";
import type * as library from "../../lib/work/library";

type AnyKey<T> = T extends unknown ? keyof T : never;
type Value<T, Key> = T extends unknown ? Key extends keyof T ? T[Key] : never : never;
type Required<T> = { [Key in keyof T]-?: object extends Pick<T, Key> ? never : Key }[keyof T];
type Item<T> = T extends readonly (infer Element)[] ? Element : never;
type IsAny<T> = 0 extends 1 & T ? true : false;

/** Paths that are required in Promised and that no variant of Sent has. A value the server types as `any` is not checked. */
type Missing<Promised, Sent, Path extends string = ""> =
  IsAny<Sent> extends true ? never : IsAny<Promised> extends true ? never
  : NonNullable<Promised> extends string | number | boolean ? never
  : NonNullable<Promised> extends readonly unknown[] ? Missing<Item<NonNullable<Promised>>, Item<NonNullable<Sent>>, `${Path}[].`>
  : { [Key in Required<NonNullable<Promised>> & string]: Key extends AnyKey<NonNullable<Sent>>
      ? Missing<NonNullable<Promised>[Key], Value<NonNullable<Sent>, Key>, `${Path}${Key}.`> : `${Path}${Key}` }[Required<NonNullable<Promised>> & string];

type Client = typeof vectorApi;
type Call = (...args: never[]) => Promise<unknown>;
type Check<Method extends keyof Client, Handler extends Call> = Client[Method] extends Call ? Missing<Awaited<ReturnType<Client[Method]>>, Awaited<ReturnType<Handler>>> : "not a call";
type Complete<Paths extends never> = Paths;
/** What a route wraps its result in, as `{ task }`. */
type In<Name extends string, Handler extends Call> = () => Promise<{ [Key in Name]: Awaited<ReturnType<Handler>> }>;

export type Contract = [
  Complete<Check<"listDiscoveryTasks", typeof marketplace.discover>>,
  Complete<Check<"getDiscoveryTask", typeof marketplace.discoverTask>>,
  Complete<Check<"listDiscoveryTasks", typeof browse.browseTasks>>,
  Complete<Check<"getDiscoveryTask", typeof browse.browseTask>>,
  Complete<Check<"listCapabilities", typeof browse.browseCapabilities>>,
  Complete<Check<"reserveSlot", typeof marketplace.reserveSlot>>,
  Complete<Check<"extendSlot", typeof marketplace.extendSlot>>,
  Complete<Check<"listParticipation", typeof marketplace.participationHistory>>,
  Complete<Check<"getFundingStatus", typeof marketplace.fundingStatus>>,
  Complete<Check<"listAppointments", typeof appointments.reviewerAppointments>>,
  Complete<Check<"getAppointment", typeof appointments.readAppointment>>,
  Complete<Check<"acceptAppointment", typeof appointments.acceptAppointment>>,
  Complete<Check<"declineAppointment", typeof appointments.declineAppointment>>,
  Complete<Check<"copyTask", In<"task", typeof service.copyTask>>>,
  Complete<Check<"listProposals", typeof proposals.listProposals>>,
  Complete<Check<"sendProposal", typeof proposals.sendProposal>>,
  Complete<Check<"listInbox", typeof inbox.inbox>>,
  Complete<Check<"listAcceptedWork", typeof library.acceptedWork>>,
  Complete<Check<"listTransactions", typeof ledger.ledger>>,
  Complete<Check<"listNotifications", typeof notifications.listNotifications>>,
  Complete<Check<"operations", typeof operations.operations>>,
  Complete<Check<"listSponsoredTasks", typeof service.listTasks>>,
  Complete<Check<"getSponsoredTask", In<"task", typeof service.getTask>>>,
  Complete<Check<"createTaskDraft", In<"task", typeof service.createDraft>>>,
  Complete<Check<"getSetupCheck", In<"setup", typeof setup.getSetupCheck>>>,
  Complete<Check<"getSubmissionDetail", typeof submissions.inspectSubmission>>,
  Complete<Check<"getReviewHistory", () => Promise<{ review: Awaited<ReturnType<typeof review.reviewView>>; settlement: Awaited<ReturnType<typeof settlement.settlementStatus>> }>>>,
  Complete<Check<"reconcileSettlement", typeof settlement.reconcileSettlement>>,
  Complete<Check<"finalizeResolution", typeof review.finalizeResolution>>,
  Complete<Check<"getWallet", typeof wallet.walletStatus>>,
];
