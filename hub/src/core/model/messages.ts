/**
 * The internal messages the thirteen modules exchange (hub-design.md section 2, the module table,
 * and sections 7 and 8). Modules talk only through these: plain data on one queue, handled in
 * the fixed module order. Every input event is also a message, under its own kind.
 */
import type {
  Message,
  MessageOf,
  MessageType,
  StartedImage,
  TransmitPriority,
} from "@hsn/protocol";
import type {
  AppErrorV2,
  AppEventBodyV2,
  AppOp,
  AppOpV2,
  AppProtoVersion,
  NotificationObject,
} from "@hsn/protocol/app";
import type { AuditRecord } from "./audit.ts";
import type { KeyUsed } from "./cipher.ts";
import type { ControlCommand, ControlReply } from "./control.ts";
import type { RejectReason } from "./errors.ts";
import type { HubEvent } from "./events.ts";
import type {
  ClientId,
  ConnId,
  DeviceId,
  LinkId,
  ModeId,
  PersonId,
  RequestId,
  ScheduleId,
  SendRef,
  Seq,
  TokenId,
} from "./ids.ts";
import type { M2ModuleName, M3M4ModuleName } from "./modules.ts";
import type { ArmState, MoveStageName, TxOutcome } from "./rows.ts";
import type { Durability } from "./store.ts";
import type { Mono } from "./time.ts";
import type { TimerKey } from "./timers.ts";

/** How a device packet reached the hub (§5 "Paths"; `path` of section 6). */
export type Arrival =
  | {
      readonly path: "lora";
      /** The gateway that forwarded it, and the link its session is on. */
      readonly gateway: DeviceId;
      readonly link: LinkId;
      /** The forwarded packet's gateway counter. */
      readonly gatewayCounter: number;
      /** When the packet finished arriving, on the gateway's microsecond clock (§6). */
      readonly gatewayMicros: number;
      /** The same moment on the hub's clock, through the session's clock mapping (section 8). */
      readonly endedAt: Mono;
      readonly rssiDbm: number;
      readonly snrQuarterDb: number;
      readonly dataRate: number;
      readonly siteChannel: number;
      /** The gateway's own link, as its packets' `path` (section 6). */
      readonly gatewayLink: "usb" | "network";
    }
  | { readonly path: "wifi"; readonly link: LinkId }
  | { readonly path: "usb"; readonly link: LinkId };

/** What a siren should do, as the alarm module decides it (section 8). */
export type SirenShould =
  | { readonly kind: "off" }
  | { readonly kind: "sound"; readonly until: Mono }
  | { readonly kind: "test"; readonly until: Mono };

/** When a radio packet should go, for a transmit request (§6). */
export type RadioTiming =
  /** At a moment on one gateway's clock: a heartbeat reply, 1 s † after the heartbeat's end. */
  | { readonly kind: "at"; readonly gateway: DeviceId; readonly gatewayMicros: number }
  /** As soon as possible, starting no later than `latest` on the hub's clock, or with no limit. */
  | { readonly kind: "asap"; readonly latest: Mono | undefined };

/** What a radio packet is, for the reply rules and the records (sections 7 and 8). */
export type RadioPurpose =
  "heartbeatReply" | "eventReply" | "disarmedNotice" | "sirenCommand" | "sirenSettings";

/** A copy of a device packet heard through a gateway (section 8, "Which gateway"). */
export interface HeardCopy {
  readonly device: DeviceId;
  readonly gateway: DeviceId;
  readonly snrQuarterDb: number;
  readonly rssiDbm: number;
  readonly at: Mono;
}

/** Where a rejected frame came from, for `rejects.via` (section 6). */
export type RejectSource = { readonly device: DeviceId } | { readonly link: LinkId };

/** Which sensors a request names: every sensor, or these. */
export type SensorSelection = "all" | readonly DeviceId[];

/** The sensor settings `hsn sensor set` changes (section 9). */
export type SensorSettingsChange = Omit<
  Extract<ControlCommand, { readonly kind: "sensorSet" }>,
  "kind" | "name"
>;

/** The site settings `hsn site set` changes (section 9). */
export type SiteSettingsChange = Omit<
  Extract<ControlCommand, { readonly kind: "siteSet" }>,
  "kind"
>;

/** What `hsn site change` asks for (section 9). */
export type SiteChangeAction =
  /** `hsn site change channel=… rate=…`: start a move; a field left out stays as it is. */
  | {
      readonly kind: "start";
      readonly channel: number | undefined;
      readonly rate: number | undefined;
    }
  /** `hsn site change status`: answered from the core's state. */
  | { readonly kind: "status" }
  /** `hsn site change cancel`: only while announcing. */
  | { readonly kind: "cancel" }
  /** `hsn site change force [--yes]`: without `yes`, it names who would be left behind and changes nothing. */
  | { readonly kind: "force"; readonly yes: boolean };

/** Fields every request from the control module carries. */
interface Requested {
  readonly request: RequestId;
  /** Who asked, for the decision records (AL8). */
  readonly actor: string;
  /** The `commands` record of the command, which the decisions it causes name (D110). */
  readonly record: Seq;
}

// M2 (m2-design.md section 2).

/**
 * Who an M2 request comes from: the hub computer (`hsn`, every permission, HD 9), the console
 * client (every permission, D61), a person through one of their clients, or a schedule entry,
 * with its own authority and never asking for confirmation (section 7, "Schedules").
 */
export type Actor =
  | { readonly kind: "computer"; readonly name: string }
  | { readonly kind: "console"; readonly client: ClientId }
  | {
      readonly kind: "person";
      readonly person: PersonId;
      readonly client: ClientId;
      /** `"Anna (client 7)"`, as `commands.actor` holds it (section 4). */
      readonly name: string;
    }
  | { readonly kind: "schedule"; readonly schedule: ScheduleId; readonly name: string };

/**
 * Where a request's answer goes: a control request, an app request, or a schedule entry's run,
 * which records `schedule_ran` or `schedule_held_back` from it in the same step (section 7).
 */
export type AnswerTo =
  | {
      readonly kind: "control";
      readonly request: RequestId;
      /**
       * The control connection the command came on (`command.conn`, m2-design.md section 6), so
       * an upload or a download on it is `UploadRef {conn, job}` (`hsn restore`, `hsn update
       * install`, `hsn backup export`).
       */
      readonly conn: ConnId;
    }
  | {
      readonly kind: "app";
      readonly conn: ConnId;
      readonly client: ClientId;
      /** The request's own `id`, for the reply. */
      readonly id: number;
      /** The change's `seq`, committed with the reply (section 3). */
      readonly seq: number | undefined;
      /**
       * The channel version the asking session agreed (docs/m3-m4-plan.md): the reply is made, and
       * kept for a retry, in that version's form (`replyOf`). Absent is version 1.
       */
      readonly proto?: AppProtoVersion;
    }
  | {
      readonly kind: "schedule";
      readonly schedule: ScheduleId;
      /** The run's `commands` record. */
      readonly record: Seq;
    };

/**
 * An operation's outcome as its owner gives it: the reply's body, or one of section 5's errors, in
 * channel version 2's scheme (`appErrorV2`, docs/m3-m4-plan.md "Error codes"), which holds every
 * version 1 error unchanged. `firmware` and `relay` refuse with version 2's values as they are.
 *
 * A version 1 session is never sent a version 2 error: the one place an outcome becomes a reply,
 * `replyOf` (`people/replies.ts`), builds version 1's `AppReply`, whose error type is version 1's
 * `AppError`, so the type check refuses to pass this error there unless it goes through
 * `version1Error` (`@hsn/protocol/app`), which sends a version 1 error as it is and anything only
 * version 2 can say as `protoUnsupported`. `hsn` is not a versioned client: its `controlError.app`
 * carries version 2's errors.
 */
export type OpOutcome =
  | { readonly ok: true; readonly body: unknown }
  | { readonly ok: false; readonly error: AppErrorV2 };

/** The confirmation a person's request carries (D50, AL12); a schedule's never asks (AL7). */
export interface Confirmation {
  readonly openDoors: boolean;
  readonly lowBattery: boolean;
}

/** Messages that are not input events. */
export type DomainMessage =
  // Timers (section 2).
  /** A due timer, delivered to its owner only, before the step's event. */
  | { readonly kind: "timer"; readonly key: TimerKey; readonly at: Mono }

  // clock (module 1).
  /** The wall clock became trusted, or stopped being so; `stepMs` is its step when it did. */
  | {
      readonly kind: "wallTrustChanged";
      readonly trusted: boolean;
      readonly stepMs: number | undefined;
    }
  /** How long the hub was down became known (section 5, D113). */
  | {
      readonly kind: "downtimeKnown";
      readonly downtimeMs: number;
      readonly source: "wallClock" | "gatewayUptime";
    }

  // registry, setup (modules 2 and 4).
  /** A device was added: provisioning has begun (section 9, D100). */
  | {
      readonly kind: "deviceAdded";
      readonly device: DeviceId;
      /** A protocol `Role`. */
      readonly role: number;
      readonly address: number;
      readonly name: string;
    }
  /** A board answered Provision (§10): accepted, refused or not valid. */
  | { readonly kind: "provisionAnswered"; readonly device: DeviceId; readonly result: number }
  /** The registry retired the name and started delivery of Removed. */
  | { readonly kind: "deviceRemoving"; readonly device: DeviceId }
  /** A packet accepted solely to deliver Removed, with no operational side effects. */
  | {
      readonly kind: "removingPacket";
      readonly device: DeviceId;
      readonly counter: number;
      readonly message: Message;
      readonly arrival: Arrival;
      readonly keyUsed: KeyUsed | undefined;
    }
  /** Removed was transmitted, or handed to a link with the given send reference. */
  | {
      readonly kind: "removalSent";
      readonly device: DeviceId;
      readonly delivery?: { readonly link: LinkId; readonly ref: SendRef };
    }
  /** A device left the alarm. Its key stays only while the registry holds it as Removing. */
  | { readonly kind: "deviceRemoved"; readonly device: DeviceId }
  /** A forced site move left this sensor behind: the registry sets it to state 5 (D115). */
  | {
      readonly kind: "deviceLeftBehind";
      readonly device: DeviceId;
      readonly move: number;
      readonly cause: Seq | undefined;
    }

  // links (module 3).
  /** A USB setup message (0xF1…) on a USB link (§10). */
  | { readonly kind: "setupFrame"; readonly link: LinkId; readonly bytes: Uint8Array }
  /** A packet on a link that carries, or may carry, a gateway. */
  | { readonly kind: "gatewayPacket"; readonly link: LinkId; readonly bytes: Uint8Array }

  // gateways, links (modules 6 and 3).
  /** A device packet to open: one forwarded by a gateway, or one on a siren's own link. */
  | { readonly kind: "devicePacket"; readonly bytes: Uint8Array; readonly arrival: Arrival }
  /** A gateway's session was proven (section 8): sirens waiting to send may do so. */
  | { readonly kind: "gatewayUp"; readonly gateway: DeviceId; readonly link: LinkId }
  /** A gateway's session ended: its link closed, or it went silent. */
  | { readonly kind: "gatewayDown"; readonly gateway: DeviceId }
  /** The outcome of a `radioOut` (section 7, "A busy gateway"). */
  | {
      readonly kind: "radioResult";
      readonly ref: SendRef;
      readonly device: DeviceId;
      readonly gateway: DeviceId | undefined;
      /** The transmit request's gateway counter (`tx_*.request_counter`), when one was sent. */
      readonly requestCounter: number | undefined;
      /** The counter of the transmit result packet that reported it (`tx_*.result_counter`). */
      readonly resultCounter: number | undefined;
      readonly outcome: TxOutcome;
      readonly sentGatewayMicros: number | undefined;
    }

  // intake (module 7).
  /** An authentic packet, accepted by the replay window (section 8, "Accepting a device packet"). */
  | {
      readonly kind: "accepted";
      readonly device: DeviceId;
      /** A protocol `Role`. */
      readonly role: number;
      readonly counter: number;
      readonly message: Message;
      readonly arrival: Arrival;
      /** The sequence number of this packet's `rx` record, for the decisions it causes. */
      readonly record: Seq;
      /** True when its counter is the highest accepted from the device: readings follow it. */
      readonly newest: boolean;
      /**
       * A Started's M3 fields (m3-updates-design section 5), as `openPacket` gives them in
       * `OpenedPacket.startedImage`: the image flags (on trial, rolled back since the last
       * confirmed image) and the failed version. Absent for any other message, and for a Started
       * from a device older than M3 (an 8-byte body), which reads as neither on trial nor rolled
       * back.
       */
      readonly startedImage?: StartedImage;
    }
  /** A rejected frame or packet, to be counted (HB15). */
  | {
      readonly kind: "rejected";
      readonly source: RejectSource;
      readonly reason: RejectReason;
      readonly address: number | undefined;
      /** The frame's first 16 bytes. */
      readonly sample: Uint8Array;
      /**
       * For a `duplicate` copy through a gateway: which gateway heard it and how well, since a
       * siren's copies count towards its best gateway (section 8).
       */
      readonly copy: HeardCopy | undefined;
    }

  // alarm (module 8).
  /** A sensor's arming state changed (section 8). */
  | {
      readonly kind: "armedChanged";
      readonly sensor: DeviceId;
      readonly arm: ArmState;
      readonly cause: Seq | undefined;
    }
  /** A disarm cancelled a running countdown: the notice goes to its newest report (D24, §4). */
  | {
      readonly kind: "countdownCancelled";
      readonly sensor: DeviceId;
      readonly newestCounter: number;
      readonly replyGateway: DeviceId | undefined;
      readonly replyRate: number;
      readonly cause: Seq;
    }
  /** What a siren should do changed (section 8, "What the siren should do"). */
  | {
      readonly kind: "sirenIntent";
      readonly siren: DeviceId;
      readonly should: SirenShould;
      readonly cause: Seq;
    }

  // sensors, sirens (modules 9 and 11).
  /** A packet to send by radio through a gateway, as a transmit request (section 8). */
  | {
      readonly kind: "radioOut";
      readonly ref: SendRef;
      readonly device: DeviceId;
      /** The sealed device packet. */
      readonly packet: Uint8Array;
      /** The hub counter `packet` uses, for the send gate. */
      readonly counter: number;
      /** The gateway to use first: the one that delivered the answered packet, or the best. */
      readonly gateway: DeviceId | undefined;
      readonly timing: RadioTiming;
      readonly dataRate: number;
      readonly powerDbm: number;
      readonly priority: TransmitPriority;
      readonly purpose: RadioPurpose;
    }

  // control (module 5), from a `command` input, to the module that owns the change.
  | ({
      readonly kind: "armRequest";
      readonly sensors: SensorSelection;
      readonly continueOpen: boolean;
    } & Requested)
  | ({ readonly kind: "disarmRequest"; readonly sensors: SensorSelection } & Requested)
  | ({
      readonly kind: "sensorSettingsRequest";
      readonly sensor: DeviceId;
      readonly change: SensorSettingsChange;
    } & Requested)
  | ({
      readonly kind: "gatewaySettingsRequest";
      readonly gateway: DeviceId;
      /** The gateway's name, for the answer. */
      readonly name: string;
      /** The settings that change; the others stay (`hsn gateway set`). */
      readonly change: {
        readonly statusIntervalS?: number;
        readonly interferenceDb?: number;
        readonly interferenceS?: number;
        readonly defaultPowerDbm?: number;
        readonly sirenPowerDbm?: number;
      };
    } & Requested)
  | ({
      readonly kind: "sirenSettingsRequest";
      readonly siren: DeviceId;
      readonly maxSoundS: number;
    } & Requested)
  | ({
      readonly kind: "sirenTestRequest";
      readonly siren: DeviceId;
      readonly seconds: number | undefined;
    } & Requested)
  | ({ readonly kind: "siteSettingsRequest"; readonly change: SiteSettingsChange } & Requested)
  | ({
      readonly kind: "siteWifiRequest";
      readonly name: Uint8Array;
      readonly password: Uint8Array;
    } & Requested)
  | ({ readonly kind: "siteSurveyRequest" } & Requested)
  /** `hsn site change …`: start, show, cancel or force a site move (D115, section 9), for site. */
  | ({ readonly kind: "siteChangeRequested"; readonly action: SiteChangeAction } & Requested)
  | ({
      readonly kind: "deviceRenameRequest";
      readonly device: DeviceId;
      readonly name: string;
    } & Requested)
  | ({ readonly kind: "deviceRemoveRequest"; readonly device: DeviceId } & Requested)
  | ({
      readonly kind: "usbAddRequest";
      readonly link: LinkId;
      readonly name: string;
      /** A protocol `Role` to set first (§10, Set role), or none. */
      readonly role: number | undefined;
    } & Requested)
  | ({ readonly kind: "usbEraseRequest"; readonly link: LinkId } & Requested)
  /** The module that handled a request gives its answer back to control. */
  | {
      readonly kind: "answer";
      readonly request: RequestId;
      readonly reply: ControlReply;
      /** The site wrote a changed Wi-Fi version in this step (D151). */
      readonly siteWifiChanged?: true;
    }

  // site (module 9): the site move of D115 (section 8, "Changing the site's channel or rate").
  /** The move's stage and target, whenever they change; sensors, gateways and sirens act on it. */
  | {
      readonly kind: "siteMove";
      /** The move's id (`site.move_id`). */
      readonly move: number;
      readonly stage: MoveStageName;
      /** The target channel, or undefined when it stays as it is. */
      readonly channel: number | undefined;
      /** The target sending rate, or undefined when it stays as it is. */
      readonly rate: number | undefined;
      readonly forced: boolean;
    }
  /** A sensor's newest packet names a version that carries the move (section 8). */
  | {
      readonly kind: "siteConfirmed";
      readonly move: number;
      readonly sensor: DeviceId;
      readonly cause: Seq;
    }
  /** A device was first heard on the new channel and rate after the switch (section 8). */
  | {
      readonly kind: "siteFollowed";
      readonly move: number;
      readonly device: DeviceId;
      readonly cause: Seq;
    }

  // audit (module 13).
  /** A record for audit to apply the warning cap to and pass on as a `record` effect (section 5). */
  | { readonly kind: "auditRecord"; readonly durability: Durability; readonly record: AuditRecord }

  // M2 (m2-design.md section 2's module table).
  /**
   * An app operation for the module that owns it (`OP_OWNERS`), from control (the hub computer),
   * app (a person or the console) or schedules: checked, made, and answered with `opAnswer`.
   */
  | {
      readonly kind: "opRequest";
      readonly owner: M2ModuleName;
      readonly op: AppOp;
      readonly actor: Actor;
      readonly answerTo: AnswerTo;
      /** The request's `commands` record, which the decisions it causes name (D110). */
      readonly record: Seq;
    }
  /**
   * The same, for every operation only version 2 names (docs/m3-m4-plan.md), whose body version
   * 1's `AppOp` cannot carry: the joint step 0's modules' (`firmware`, `relay`), and the version 2
   * rows of modules that came before (`upkeep`'s `backup.keyHeld`, `update.offers`, `update.fetch`;
   * `setup`'s `pair.prepare`, `pair.finish`). `app` answers its own (`presence.set`). Each owner
   * checks `owner`; answered with `opAnswer`, as `opRequest` is.
   */
  | {
      readonly kind: "v2OpRequest";
      readonly owner: M3M4ModuleName | M2ModuleName | "setup";
      readonly op: AppOpV2;
      readonly actor: Actor;
      readonly answerTo: AnswerTo;
      readonly record: Seq;
    }
  /** The owner's answer: control turns it into a `respond`, app into an `appSend` reply. */
  | { readonly kind: "opAnswer"; readonly answerTo: AnswerTo; readonly outcome: OpOutcome }
  /** control: `hsn open` asks people for a one-time console token (section 5, "The console"). */
  | ({
      readonly kind: "consoleTokenRequest";
      /**
       * Who asks, a parameter of the request that sets the token's lifetime: `hsn open`'s 2 minutes
       * ‡ or an installer's first opening's 10 ‡ (`HubRules.people`).
       */
      readonly for: "open" | "installer";
    } & Requested)
  /** control: `hsn open` waits for its console token's use or expiry; people answers `{used}`. */
  | ({ readonly kind: "consoleTokenWaitRequest"; readonly token: TokenId } & Requested)
  /** people: a client was linked; its sessions may start. */
  | { readonly kind: "clientAdded"; readonly client: ClientId; readonly person: PersonId | null }
  /** people: a client was removed; the shell closes its sessions (`closeClient`). */
  | { readonly kind: "clientRemoved"; readonly client: ClientId }
  /**
   * layout: an arming request resolved to sensors (a mode switch, a group, a sensor), for alarm,
   * which arms them as built (HD 8) and answers, or refuses with `needsConfirmation`.
   */
  | {
      readonly kind: "armSensors";
      readonly sensors: readonly DeviceId[];
      /**
       * Set when the request was a switch to this mode, which arms `sensors` and disarms the rest
       * (Disarmed: `sensors: []`); alarm records the per-sensor decisions.
       */
      readonly mode: ModeId | undefined;
      readonly confirm: Confirmation | undefined;
      readonly actor: Actor;
      readonly answerTo: AnswerTo;
      readonly record: Seq;
    }
  /**
   * layout: a disarm resolved to sensors. A switch is always one `armSensors`. Every request whose
   * actor is a schedule holds back its triggers and counting sensors (D117): it follows the actor.
   */
  | {
      readonly kind: "disarmSensors";
      readonly sensors: readonly DeviceId[];
      readonly actor: Actor;
      readonly answerTo: AnswerTo;
      readonly record: Seq;
    }
  /** notify: a notification raised, for `app` to send to these clients' sessions (section 7). */
  | {
      readonly kind: "notificationRaised";
      readonly notification: NotificationObject;
      readonly clients: readonly ClientId[];
      /**
       * When the event it tells of happened (wall time), for version 2's `happenedAtMs` (D102):
       * `app` adds it to the object on a version 2 session only, since version 1's object refuses
       * it. Null for a notification raised as its event happened; absent until `notify` gives it.
       */
      readonly happenedAtMs?: number | null;
    }

  // The joint step 0 of M3 and M4 (docs/m3-m4-plan.md).
  /**
   * firmware: an Update offer (0x83) for the module that owns the device's key (HD 2: `firmware`
   * decides, the owner seals): `sensors` binds it to the packet it answers, `sirens` sends it as
   * settings are (strictly higher counter), `gateways` inside the session (m3-updates section 5).
   * `answers` is the sensor packet it is bound to, when there is one.
   */
  | {
      readonly kind: "sensorWifiDetails";
      readonly device: DeviceId;
      readonly answers: { readonly counter: number; readonly record: Seq };
    }
  | {
      readonly kind: "updateOffer";
      readonly device: DeviceId;
      readonly offer: MessageOf<typeof MessageType.UpdateOffer>;
      readonly answers: { readonly counter: number; readonly record: Seq } | undefined;
    }
  /**
   * intake: an authentic packet under a device's old key while its `rekey` is set (D141): its tag
   * verified with `key`, its `rx` row flagged `oldKey`, its replay window untouched. Never acted
   * on: the module that owns the device's key answers it with a Key change (0x84).
   */
  | {
      readonly kind: "oldKeyPacket";
      readonly device: DeviceId;
      /** A protocol `Role`. */
      readonly role: number;
      readonly counter: number;
      readonly message: Message;
      readonly arrival: Arrival;
      readonly record: Seq;
    }
  /**
   * firmware: a `deviceUpdate` event is due (m3-updates section 4: a transition of the device's
   * update, or progress at most every `HubRules.firmware.progressEventEveryMs` ‡), for `app` to send
   * to the sessions of people with manage system that follow the `devices` topic, as it sends
   * `notificationRaised`'s. `app` sits before `firmware` in `MODULE_ORDER`, so it takes the message
   * in a later turn of the same step's queue (HD 2), and sends the event in that step. `body` is the
   * event's body exactly as sent.
   */
  | { readonly kind: "deviceUpdateEvent"; readonly body: DeviceUpdateEventBody };

/** A `deviceUpdate` event's body (channel version 2, `APP_EVENTS_V2.deviceUpdate`). */
export type DeviceUpdateEventBody = AppEventBodyV2<"deviceUpdate">;

/** Every message on the dispatcher's queue: input events and domain messages. */
export type Internal = HubEvent | DomainMessage;
