/**
 * Notifications (m2-design.md section 7, "Notifications"; D69, D75, D92, D102): the person's
 * notifications, read or not, marked read (routine, no `seq`); this browser's optional categories;
 * and, over every screen, the critical ones: a banner, a sound if the browser allows one (most only
 * after the page has been touched), and the browser's own notification if the person allowed it.
 * A web page is no substitute for push: a closed tab is told nothing (section 13), and the screen
 * says so.
 */
import {
  type HistoryRow,
  type NotificationObject,
  OPTIONAL_CATEGORIES,
  type OptionalCategory,
} from "@hsn/protocol/app";
import { fromHex } from "@hsn/protocol/messages";
import { EVENT_AT_DETAIL_BYTES, eventAtOf } from "@hsn/protocol/records";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { askNoticePermission, noticePermission, showNotice, tone } from "../platform/alerts";
import type { NoticePermission } from "../platform/alerts-types";
import { selectCriticalNotices } from "../state/critical-notices";
import { learnPrefs, markRead } from "../state/live";
import { deviceName, type Translate } from "../state/words";
import { formatTime } from "./format";
import { HERE } from "./words-here";
import { PhoneAlertsSection } from "./phone-alerts";
import { TestAlert } from "./test-alert";
import { useAction, useHub, useLive, useRead } from "./hub-context";
import { notificationTarget } from "./notification-target";
import {
  Actions,
  Body,
  Button,
  Done,
  Facts,
  Failure,
  Heading,
  LinkRow,
  List,
  Notice,
  Section,
  TextLink,
  Toggle,
} from "./parts";

type Devices = Parameters<typeof deviceName>[1];

/** A notification in words: its category, the device it names, and whether it came late. */
export function notificationWords(
  t: Translate,
  devices: Devices,
  n: NotificationObject,
  missedOpeningTime?: string,
): string {
  const what = t(`notifications.category.${n.category}`);
  const text =
    missedOpeningTime !== undefined && n.device !== null
      ? `${t("notifications.missedOpening", { name: deviceName(t, devices, n.device) })} ${missedOpeningTime}`
      : n.device === null
        ? what
        : t("notifications.about", { what, device: deviceName(t, devices, n.device) });
  return n.delayed ? `${text} ${t("notifications.delayed")}` : text;
}

/** Gives both notification surfaces a link with a spoken destination. */
function notificationLink(t: Translate, devices: Devices, n: NotificationObject, words: string) {
  const href = notificationTarget(n);
  const where =
    href.startsWith("/device/") && n.device !== null
      ? deviceName(t, devices, n.device)
      : t(`nav.${href.slice(1) || "home"}`);
  return { href, accessibilityLabel: t("notifications.open", { what: words, where }) };
}

/** Decodes both wall times only from the decision that raised this notification. */
function missedOpeningWindow(
  row: HistoryRow["row"] | undefined,
  cause: number,
  device: number,
): readonly [number, number] | null {
  if (
    row?.kind !== "decision" ||
    row.row.seq !== cause ||
    row.row.kind !== "door_changes_missed" ||
    row.row.deviceId !== device ||
    row.row.detail?.length !== EVENT_AT_DETAIL_BYTES * 4
  )
    return null;
  const bytes = fromHex(row.row.detail);
  const start = eventAtOf(bytes.subarray(0, EVENT_AT_DETAIL_BYTES));
  const end = eventAtOf(bytes.subarray(EVENT_AT_DETAIL_BYTES));
  return start !== undefined && end !== undefined && start > 0 && start < end && end <= 8.64e15
    ? [start, end]
    : null;
}

/** Looks up one immutable decision through the hub's history permissions. */
function useMissedOpeningWindow(n: NotificationObject) {
  const hub = useHub();
  const session = useLive((s) => s.session);
  const people = useLive((s) => s.stale.people);
  const connected = useLive((s) => s.connection.kind === "open");
  const { device, cause } = n;
  const lookup =
    n.kind === "door_changes_missed" &&
    session !== null &&
    device !== null &&
    cause !== null &&
    cause < Number.MAX_SAFE_INTEGER;
  return useQuery({
    // A different home or changed access must use the hub's current history permissions.
    queryKey: lookup
      ? ["missedOpeningWindow", session, people, device, cause]
      : ["noOpeningWindow"],
    enabled: connected && lookup,
    staleTime: Infinity,
    /** The exclusive cursor puts the matching decision first if the viewer may see it. */
    queryFn: async () => {
      if (!lookup) return null;
      const outcome = await hub.request("history.query", {
        devices: [device],
        kinds: ["decision"],
        before: cause + 1,
        limit: 1,
      });
      return outcome.ok ? missedOpeningWindow(outcome.body.rows[0]?.row, cause, device) : null;
    },
  }).data;
}

/** Shows one notification and adds the approximate time for a missed opening. */
function NotificationItem({
  n,
  onRead,
}: {
  readonly n: NotificationObject;
  readonly onRead: (seq: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const devices = useLive((s) => s.devices);
  const info = useLive((s) => s.hub);
  const window = useMissedOpeningWindow(n);
  const clock = n.clockOk || info === null ? info : { ...info, clockTrusted: false };
  const at = formatTime(t, i18n.language, clock, n.atMs);
  const missedOpeningTime =
    n.kind !== "door_changes_missed"
      ? undefined
      : window == null
        ? t("notifications.missedOpeningAtOrBefore", { time: at })
        : t("notifications.missedOpeningBetween", {
            start: formatTime(t, i18n.language, clock, window[0]),
            end: formatTime(t, i18n.language, clock, window[1]),
          });
  const words = notificationWords(t, { devices }, n, missedOpeningTime);
  const facts = [
    at,
    n.critical ? t("notifications.critical") : undefined,
    n.read ? t("notifications.read") : t("notifications.unread"),
  ];
  /** Uses the same read operation as the separate button before following an unread link. */
  function markThisRead() {
    onRead(n.seq);
  }
  return (
    <LinkRow
      href={notificationTarget(n)}
      testID={`notification-${String(n.seq)}`}
      name={words}
      detail={<Facts items={facts} />}
      {...(n.read ? {} : { onPress: markThisRead })}
    >
      {n.read ? null : (
        <Actions>
          <Button kind="quiet" label={t("notifications.markRead")} onPress={markThisRead} />
        </Actions>
      )}
    </LinkRow>
  );
}

function Categories() {
  const { t } = useTranslation();
  const hub = useHub();
  const prefs = useAction("notifications.prefs");
  const stored = useLive((s) => s.notificationPrefs);
  // What this browser is told now (the snapshot's, then each reply's); the toggles start from it.
  const [on, setOn] = useState<readonly OptionalCategory[] | undefined>();
  const shown = on ?? stored?.categories ?? OPTIONAL_CATEGORIES;
  return (
    <Section label={t("notifications.categoriesTitle", HERE)}>
      <Heading level={2}>{t("notifications.categoriesTitle", HERE)}</Heading>
      <Body>{t("notifications.categoriesIntro", HERE)}</Body>
      {OPTIONAL_CATEGORIES.map((category) => (
        <Toggle
          key={category}
          label={t(`notifications.category.${category}`)}
          value={shown.includes(category)}
          onChange={(value) => {
            setOn(value ? [...shown, category] : shown.filter((c) => c !== category));
          }}
        />
      ))}
      <Actions>
        <Button
          label={t("notifications.saveCategories")}
          busy={prefs.busy}
          testID="save-categories"
          onPress={() =>
            void prefs.run({ categories: shown }).then((outcome) => {
              if (outcome.ok) {
                hub.live.setState(learnPrefs(hub.live.getState(), outcome.body), true);
                setOn(undefined);
              }
            })
          }
        />
      </Actions>
      {prefs.outcome === undefined ? null : prefs.outcome.ok ? (
        <Done text={t("editing.saved")} />
      ) : (
        <Failure outcome={prefs.outcome} />
      )}
    </Section>
  );
}

function BrowserNotifications() {
  const { t } = useTranslation();
  const asked = noticePermission();
  const supported = asked !== "unsupported";
  const [permission, setPermission] = useState<NoticePermission>(supported ? asked : "denied");
  return (
    <Section label={t("notifications.browserTitle", HERE)}>
      <Heading level={2}>{t("notifications.browserTitle", HERE)}</Heading>
      <Body>{t("notifications.closedTab", HERE)}</Body>
      {!supported ? (
        <Body>{t("notifications.browserNone", HERE)}</Body>
      ) : permission === "granted" ? (
        <Body>{t("notifications.browserOn")}</Body>
      ) : permission === "denied" ? (
        <Body>{t("notifications.browserDenied")}</Body>
      ) : (
        <Actions>
          <Button
            kind="quiet"
            label={t("notifications.browserAsk")}
            onPress={() => void askNoticePermission().then(setPermission)}
          />
        </Actions>
      )}
    </Section>
  );
}

export function NotificationsScreen() {
  const { t } = useTranslation();
  const hub = useHub();
  const list = useRead("notifications.list", { limit: 100 }, "notifications");
  const read = useAction("notifications.read");
  const [readHere, setReadHere] = useState<readonly number[]>([]);
  const items = useMemo(
    () =>
      list.data?.ok === true
        ? list.data.body.notifications.map((n) =>
            readHere.includes(n.seq) ? { ...n, read: true } : n,
          )
        : [],
    [list.data, readHere],
  );
  const markSeqs = (seqs: readonly number[]) => {
    if (seqs.length === 0) return;
    void read.run({ seqs }).then((outcome) => {
      if (!outcome.ok) return;
      setReadHere((done) => [...done, ...seqs]);
      hub.live.setState(markRead(hub.live.getState(), seqs), true);
    });
  };
  const unread = items.filter((n) => !n.read).map((n) => n.seq);
  return (
    <>
      <Section label={t("notifications.listTitle")}>
        <Heading level={2}>{t("notifications.listTitle")}</Heading>
        {list.data !== undefined && !list.data.ok ? <Failure outcome={list.data} /> : null}
        {items.length === 0 ? <Body muted>{t("notifications.none")}</Body> : null}
        {unread.length === 0 ? null : (
          <Actions>
            <Button
              kind="quiet"
              label={t("notifications.markAllRead")}
              busy={read.busy}
              onPress={() => {
                markSeqs(unread);
              }}
              testID="mark-all-read"
            />
          </Actions>
        )}
        {read.outcome !== undefined && !read.outcome.ok ? <Failure outcome={read.outcome} /> : null}
        <List>
          {items.map((n) => (
            <NotificationItem
              key={n.seq}
              n={n}
              onRead={(seq) => {
                markSeqs([seq]);
              }}
            />
          ))}
        </List>
      </Section>
      <Categories />
      <PhoneAlertsSection fallback={<BrowserNotifications />} />
      <TestAlert />
    </>
  );
}

/** Summarizes recent unread critical notifications and alerts the person to new ones. */
export function CriticalNotices() {
  const { t } = useTranslation();
  const hub = useHub();
  const all = useLive((s) => s.notifications);
  const devices = useLive((s) => s.devices);
  const read = useAction("notifications.read");
  const critical = useMemo(() => all.filter((n) => n.critical && !n.read), [all]);
  const [now, setNow] = useState(Date.now);
  const band = useMemo(() => selectCriticalNotices(all, now), [all, now]);
  const { nextChangeAtMs } = band;
  useEffect(() => {
    if (!Number.isFinite(nextChangeAtMs)) return;
    // Refresh on the next change even when no notification or read arrives.
    const delay = Math.min(nextChangeAtMs - Date.now(), 2 ** 31 - 1);
    const timer = setTimeout(
      () => {
        setNow(Date.now());
      },
      Math.max(0, delay),
    );
    return () => {
      clearTimeout(timer);
    };
  }, [nextChangeAtMs, now]);
  const told = useRef(new Set<number>());
  useEffect(() => {
    const fresh = critical.filter((n) => !told.current.has(n.seq));
    if (fresh.length === 0) return;
    for (const n of fresh) told.current.add(n.seq);
    tone();
    // The tag makes every tab's notice of one notification the same one.
    for (const n of fresh)
      showNotice(
        t("notifications.criticalTitle"),
        notificationWords(t, { devices }, n),
        String(n.seq),
      );
  }, [critical, devices, t]);
  if (band.lines.length === 0) return null;
  return (
    <Notice kind="danger" live="assertive" testID="critical-notices">
      <Heading level={2}>{t("notifications.criticalTitle")}</Heading>
      {band.lines.map(({ newest, count }) => {
        const what = notificationWords(t, { devices }, newest);
        const words = count === 1 ? what : t("notifications.groupCount", { what, count });
        return (
          <TextLink
            key={newest.seq}
            label={words}
            {...notificationLink(t, { devices }, newest, words)}
          />
        );
      })}
      {band.more > 0 ? (
        <TextLink href="/notifications" label={t("notifications.more", { count: band.more })} />
      ) : null}
      <Actions>
        <Button
          kind="quiet"
          label={t("notifications.markRead")}
          busy={read.busy}
          onPress={() => {
            const { recent } = selectCriticalNotices(band.recent, Date.now());
            const seqs = recent.map((n) => n.seq);
            if (seqs.length === 0) return;
            void read.run({ seqs }).then((outcome) => {
              if (outcome.ok) hub.live.setState(markRead(hub.live.getState(), seqs), true);
            });
          }}
        />
      </Actions>
      {read.outcome !== undefined && !read.outcome.ok ? <Failure outcome={read.outcome} /> : null}
    </Notice>
  );
}
