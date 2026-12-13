// The introduction: five steps on the first start of the desktop app, each
// leaving something done or known. It welcomes, connects (the one step that
// cannot be skipped until there is a connection), says what controls can do
// and how Stop is held, asks for notifications in context, and shows the keys
// that matter. Each step's picture is printed in through the wordmark's
// dither; at the end the console itself arrives through it.

import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button, Icon, KeyCombo, Switch, TextField, cx, useToast } from "../../ds/index.ts";
import { dissolve, runDither, runField, type Painter } from "../../ds/dither.ts";
import { apiUrl, backendLabel, controlsEnabled } from "../../lib/api.ts";
import { isDesktop } from "../../lib/desktop.ts";
import { setPref, state, useStore } from "../../lib/store.ts";
import { preloadSounds } from "../../lib/sounds.ts";
import { recheckControls, refusalNote } from "../../app/controls.tsx";
import { toggleNotifications } from "../../app/notifications.ts";
import { desktopStatus, probeHost, sshHosts, type DesktopStatus, type Found, type SshHost } from "./intro.ts";
import { sshAdvice, silentBackendAdvice, type SshAdvice } from "../../lib/sshAdvice.ts";
import { SCENE, alerts, connection, controls, keys, welcome, type Link } from "./scenes.ts";
import "./onboarding.css";

const STEPS = ["Welcome", "Connect", "Controls", "Alerts", "Keys"] as const;

export function Onboarding({ startAt = 0, onDone }: { startAt?: number; onDone: () => void }) {
  const [step, setStep] = useState(startAt);
  const [leaving, setLeaving] = useState(false);
  const [linked, setLinked] = useState(!isDesktop);
  const heading = useRef<HTMLHeadingElement>(null);
  const veil = useRef<HTMLCanvasElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const last = STEPS.length - 1;
  // The connection step holds until there is one; every other can be passed.
  const blocked = step === 1 && !linked;

  const go = (to: number) => setStep(Math.max(0, Math.min(last, to)));
  const finish = () => {
    if (!linked || leaving) return;
    setPref("introDone", true);
    setLeaving(true);
  };

  // Already connected (a later start, or shown again from Settings): any
  // step can be passed from the first one.
  useEffect(() => {
    if (!isDesktop) return;
    void desktopStatus().then(desktop => {
      const phase = desktop?.status.phase.toLowerCase();
      if (phase === "up" || phase === "direct") setLinked(true);
    });
  }, []);

  // A new step: its heading takes the focus, for screen readers and the keys.
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [step]);

  // ← → between steps (not while typing), Esc to the end.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (leaving) return;
      const typing = event.target instanceof HTMLElement && event.target.matches("input, textarea, select");
      if (event.key === "Escape") {
        event.preventDefault();
        if (typing) (event.target as HTMLElement).blur();
        else finish();
      } else if (!typing && event.key === "ArrowRight" && !blocked) {
        event.preventDefault();
        if (step === last) finish();
        else go(step + 1);
      } else if (!typing && event.key === "ArrowLeft") {
        event.preventDefault();
        go(step - 1);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  // The end: the introduction goes out through the grain, the console under
  // it. Before the paint, so the console never shows bare for a frame.
  useLayoutEffect(() => {
    if (!leaving) return;
    const canvas = veil.current;
    const color = getComputedStyle(root.current ?? document.body).getPropertyValue("--color-bg").trim() || "#000";
    if (!canvas) return onDone();
    const run = dissolve(canvas, color, 900);
    // A critical alert arriving meanwhile cuts it short: the console must be seen.
    const critical = () => state.alerts.filter(alert => alert.severity === "critical" && !alert.acked).length;
    const before = critical();
    const cut = () => { if (critical() > before) run.stop(); };
    const timer = window.setInterval(cut, 100);
    void run.done.then(() => { window.clearInterval(timer); onDone(); });
    return () => { window.clearInterval(timer); run.stop(); };
  }, [leaving, onDone]);

  return (
    <div ref={root} className={cx("onboarding", leaving && "onboarding--leaving")} role="dialog" aria-modal="true" aria-labelledby="onboarding-title">
      {/* The window moves by this strip, as by the console's title bar it covers. */}
      {isDesktop ? <div className="onboarding__titlebar" data-tauri-drag-region="" /> : null}
      {leaving ? <canvas ref={veil} className="onboarding__veil" aria-hidden="true" /> : <Field />}
      {leaving ? null : (
        <div className="onboarding__inner">
          <Progress step={step} />
          {step === 0 ? <Welcome headingRef={heading} /> : null}
          {step === 1 ? <Connect headingRef={heading} onLinked={setLinked} /> : null}
          {step === 2 ? <Controls headingRef={heading} /> : null}
          {step === 3 ? <Alerts headingRef={heading} /> : null}
          {step === 4 ? <Keys headingRef={heading} /> : null}
          <div className="onboarding__actions">
            {step > 0 ? <Button variant="secondary" onClick={() => go(step - 1)}>Back</Button> : <span />}
            <span className="onboarding__skip">
              {step < last && linked ? <Button variant="ghost" onClick={finish}>Skip</Button> : null}
              {step < last
                ? <Button variant="primary" disabled={blocked} onClick={() => go(step + 1)}>{step === 0 ? "Start" : "Next"}</Button>
                : <Button variant="primary" disabled={!linked} onClick={finish}>Open monte</Button>}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

/** The grain behind every step, gathering a little under the pointer. */
function Field() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => (canvas.current ? runField(canvas.current) : undefined), []);
  return <canvas ref={canvas} className="onboarding__field" aria-hidden="true" />;
}

/** Five cells that fill as the steps go by: the current one in grain. */
function Progress({ step }: { step: number }) {
  return (
    <div className="onboarding__progress">
      <ol className="onboarding__cells" aria-label={`Step ${step + 1} of ${STEPS.length}: ${STEPS[step]}`}>
        {STEPS.map((name, i) => (
          <li key={name} className={cx("onboarding__cell", i < step && "is-done", i === step && "is-current")} aria-hidden="true" />
        ))}
      </ol>
      <span className="onboarding__count" aria-hidden="true">{STEPS[step]} <span>· {step + 1} of {STEPS.length}</span></span>
    </div>
  );
}

/** A step's picture, printed in through the dither when the step opens. */
function Scene({ paint, tone, label }: { paint: Painter; tone?: "ok" | "critical" | "warning"; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const painter = useRef(paint);
  painter.current = paint;
  useEffect(() => {
    if (!canvas.current) return;
    return runDither(canvas.current, (ctx, t) => painter.current(ctx, t), { ...SCENE, cell: 2, arriveMs: 1000, animate: true });
  }, []);
  return <canvas ref={canvas} className={cx("onboarding__scene", tone && `onboarding__scene--${tone}`)} role="img" aria-label={label} />;
}

function Step({ headingRef, title, children, scene }: { headingRef: React.Ref<HTMLHeadingElement>; title: string; children: ReactNode; scene: ReactNode }) {
  return (
    <section className="onboarding__step">
      <div className="onboarding__plate">{scene}</div>
      <h1 id="onboarding-title" ref={headingRef} tabIndex={-1} className="onboarding__title">{title}</h1>
      <div className="onboarding__body">{children}</div>
    </section>
  );
}

type HeadingRef = { headingRef: React.Ref<HTMLHeadingElement> };

function Welcome({ headingRef }: HeadingRef) {
  return (
    <Step headingRef={headingRef} title="Welcome" scene={<Scene paint={welcome} label="The monte wordmark" />}>
      <p>The console for the market-making strategies: their health, books, fills and alerts as they happen, and the controls to change their course.</p>
      <p className="onboarding__muted">Four short steps: connect, controls, alerts and keys.</p>
    </Step>
  );
}

const MAX_OFFERED = 6;

const PROBE_LABEL: Record<Found | "checking", string> = {
  checking: "asking…",
  backend: "backend here",
  noBackend: "no backend on this port",
  unreachable: "cannot log in",
};

const PHASE_LINK: Record<string, Link> = { unset: "unset", connecting: "connecting", up: "up", direct: "up", down: "down" };

/**
 * The server to connect to, and the connection coming up as it really does:
 * the tunnel, the viewer answering through it, the first data arriving.
 */
function Connect({ headingRef, onLinked }: HeadingRef & { onLinked: (linked: boolean) => void }) {
  const [desktop, setDesktop] = useState<DesktopStatus | null>(null);
  const [host, setHost] = useState("");
  const [port, setPort] = useState("8787");
  const [filled, setFilled] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [answers, setAnswers] = useState(false);
  const [hosts, setHosts] = useState<SshHost[]>([]);
  // What each host answered when asked for the backend, by alias.
  const [probes, setProbes] = useState<Record<string, Found | "checking">>({});
  const [probeNotes, setProbeNotes] = useState<Record<string, string>>({});
  // When the tunnel came up, to tell a backend still starting from one not there.
  const [upSince, setUpSince] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const data = useStore(() => state.connection.lastEventMs != null);

  useEffect(() => {
    let alive = true;
    const poll = async () => {
      const [status, health] = await Promise.all([
        isDesktop ? desktopStatus() : Promise.resolve(null),
        fetch(apiUrl("/healthz"), { cache: "no-store" }).then(r => r.ok, () => false),
      ]);
      if (!alive) return;
      setDesktop(status);
      setAnswers(health);
      setNow(Date.now());
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 1000);
    return () => { alive = false; window.clearInterval(timer); };
  }, []);

  // The aliases in ~/.ssh/config, read once: the likeliest first.
  useEffect(() => {
    if (!isDesktop) return;
    let alive = true;
    void sshHosts(Number(port) || 8787).then(found => { if (alive) setHosts(found); });
    return () => { alive = false; };
    // Read once: the ranking by port is a hint, not a filter.
  }, []);

  // What was saved; with nothing saved, the one host that already forwards
  // the viewer, or the only host there is. Filled, never connected: Connect
  // stays the operator's.
  useEffect(() => {
    if (!desktop || filled) return;
    setFilled(true);
    if (desktop.settings.remotePort) setPort(String(desktop.settings.remotePort));
    if (desktop.settings.sshHost) setHost(desktop.settings.sshHost);
  }, [desktop, filled]);
  useEffect(() => {
    if (!filled || host || desktop?.settings.sshHost) return;
    const likely = hosts.filter(h => h.forwardsViewer);
    const guess = likely.length === 1 ? likely[0] : hosts.length === 1 ? hosts[0] : null;
    if (guess) setHost(guess.alias);
    // Only when the list arrives or the saved settings are known.
  }, [filled, hosts]);

  const realPhase = (desktop?.status.phase ?? (isDesktop ? "unset" : "direct")).toLowerCase();
  // A failure, or an attempt, for a host no longer in the field is no longer
  // the news: the field is what the operator is about to connect to.
  const tried = desktop?.status.host ?? "";
  const stale = isDesktop && !desktop?.direct && tried !== "" && host.trim() !== tried && (realPhase === "down" || realPhase === "connecting");
  const phase = stale ? "unset" : realPhase;
  const link: Link = PHASE_LINK[phase] ?? "unset";
  const tunnel = link === "up";
  const linked = tunnel && answers;
  useEffect(() => { onLinked(!isDesktop || linked); }, [linked, onLinked]);
  useEffect(() => { setUpSince(tunnel ? Date.now() : null); }, [tunnel]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const response = await fetch("/__desktop/connection", { method: "POST", body: new URLSearchParams({ host: host.trim(), port: port.trim() }) });
      if (!response.ok) setError(await response.text());
    } catch (failure) {
      setError((failure as Error).message);
    }
    setSaving(false);
  };

  const staleNote = stale && realPhase === "down" ? `${tried} did not connect` : "";
  const down = phase === "down" ? `${desktop?.status.detail || "ssh stopped"}${desktop?.status.retryIn ? ` · trying again in ${desktop.status.retryIn}s` : ""}` : "";
  // What to do about it: from what ssh said, or a backend silent behind an open tunnel.
  const advice: SshAdvice | null = phase === "down"
    ? sshAdvice(desktop?.status.detail ?? "", desktop?.status.host || host)
    : tunnel && !answers && upSince != null && now - upSince > 5000 ? silentBackendAdvice(port) : null;
  // While typing, the hosts that match; once the field holds one, all of them.
  const chosen = host.trim();
  const typed = hosts.some(h => h.alias === chosen) ? "" : chosen.toLowerCase();
  const offered = hosts.filter(h => !typed || h.alias.toLowerCase().includes(typed) || h.hostName?.toLowerCase().includes(typed)).slice(0, MAX_OFFERED);
  const probing = Object.values(probes).includes("checking");
  // What hosts answered was for the port asked about.
  useEffect(() => { setProbes({}); setProbeNotes({}); }, [port]);

  // Asked for: each host offered is asked, at once, whether the backend is
  // behind it on this port. The one that has it, if only one, is filled in.
  const findBackend = async () => {
    const asked = offered.map(h => h.alias);
    setProbes(Object.fromEntries(asked.map(alias => [alias, "checking" as const])));
    setProbeNotes({});
    const answers = await Promise.all(asked.map(async alias => {
      const probe = await probeHost(alias, port.trim() || "8787");
      setProbes(now => ({ ...now, [alias]: probe.found }));
      setProbeNotes(now => ({ ...now, [alias]: probe.detail }));
      return { alias, found: probe.found };
    }));
    const with_ = answers.filter(a => a.found === "backend");
    if (with_.length === 1) setHost(with_[0].alias);
  };
  const tone = link === "up" && answers ? "ok" : link === "down" ? "critical" : undefined;
  return (
    <Step headingRef={headingRef} title="Connect to the backend" scene={<Scene paint={connection(link)} tone={tone} label={`The link to the backend: ${link}`} />}>
      {isDesktop && !desktop?.direct ? (
        <>
          <p>monte reaches the backend through an SSH tunnel, with your own <code>ssh</code> and keys. Pick the server you log in to, or type it as you would after <code>ssh</code>.</p>
          <form className="onboarding__form" onSubmit={submit}>
            <TextField label="SSH host" placeholder="alias or user@machine" value={host} onChange={event => setHost(event.target.value)} autoComplete="off" spellCheck={false} autoCapitalize="off" required />
            <TextField label="Remote port" inputMode="numeric" pattern="[0-9]+" value={port} onChange={event => setPort(event.target.value)} required />
            <Button type="submit" variant={linked ? "secondary" : "primary"} disabled={saving || !host.trim()}>{saving ? "Saving…" : tunnel ? "Reconnect" : "Connect"}</Button>
          </form>
          {offered.length ? (
            <div className="onboarding__hosts" role="group" aria-label="Hosts from ~/.ssh/config">
              <span className="onboarding__hosts-label">
                From your ~/.ssh/config
                {offered.length > 1 ? (
                  <button type="button" className="onboarding__find" disabled={probing || !port.trim()} onClick={() => void findBackend()}>
                    <Icon name="search" size={11} />
                    {probing ? "Looking…" : `Find the backend on port ${port.trim() || 8787}`}
                  </button>
                ) : null}
              </span>
              <div className="onboarding__host-list">
                {offered.map(h => {
                  const probe = probes[h.alias];
                  const tag = probe ? PROBE_LABEL[probe] : h.forwardsViewer ? `forwards ${port || 8787}` : "";
                  return (
                    <button
                      key={h.alias}
                      type="button"
                      className={cx("onboarding__host", h.alias === chosen && "is-selected", probe && `is-${probe}`)}
                      aria-pressed={h.alias === chosen}
                      title={probeNotes[h.alias] || undefined}
                      onClick={() => setHost(h.alias)}
                    >
                      <span className="onboarding__host-alias">{h.alias}</span>
                      {tag ? <span className="onboarding__host-tag">{tag}</span> : null}
                      <span className="onboarding__host-meta">{h.hostName || h.user ? `${h.user ? `${h.user}@` : ""}${h.hostName ?? h.alias}` : ""}</span>
                      <span className="onboarding__host-mark" aria-hidden="true">{h.alias === chosen ? <Icon name="check" size={11} /> : null}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : hosts.length === 0 ? (
            <p className="onboarding__muted">No hosts in ~/.ssh/config: type <code>user@machine</code>, as you would after <code>ssh</code>.</p>
          ) : null}
        </>
      ) : (
        <p>{isDesktop ? "This app was started with a backend of its own" : "This console is served with its backend"}: <code>{desktop?.status.detail || backendLabel}</code>.</p>
      )}
      <ul className="onboarding__checks" aria-live="polite">
        {isDesktop ? <Check state={tunnel ? "done" : link === "down" ? "failed" : link === "connecting" ? "busy" : "idle"} label={desktop?.direct ? "Backend address set" : "SSH tunnel open"} detail={down} note={staleNote} /> : null}
        <Check state={answers ? "done" : tunnel || !isDesktop ? "busy" : "idle"} label="The backend answers" />
        <Check state={data ? "done" : answers ? "busy" : "idle"} label="Data arriving" />
      </ul>
      {advice ? <Advice advice={advice} /> : null}
      {error ? <p className="onboarding__error" role="alert">{error}</p> : null}
    </Step>
  );
}

/** What to do, with the command to run once offered to copy. */
function Advice({ advice }: { advice: SshAdvice }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    if (!advice.command) return;
    void navigator.clipboard?.writeText(advice.command).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1500); }, () => {});
  };
  return (
    <div className="onboarding__advice" role="status">
      <p>{advice.text}</p>
      {advice.command ? (
        <div className="onboarding__command">
          <code>{advice.command}</code>
          <Button size="sm" variant="ghost" onClick={copy}>{copied ? "Copied" : "Copy"}</Button>
        </div>
      ) : null}
    </div>
  );
}

function Check({ state: now, label, detail, note }: { state: "idle" | "busy" | "done" | "failed"; label: string; detail?: string; note?: string }) {
  const icon = now === "done" ? "check" : now === "failed" ? "critical" : null;
  return (
    <li className={cx("onboarding__check", `is-${now}`)}>
      <span className="onboarding__check-mark" aria-hidden="true">{icon ? <Icon name={icon} size={12} /> : null}</span>
      <span>{label}<span className="sr-only">: {{ idle: "not yet", busy: "in progress", done: "done", failed: "failed" }[now]}</span>{detail ? <small>{detail}</small> : null}{note ? <small className="onboarding__check-note">{note}</small> : null}</span>
    </li>
  );
}

function Controls({ headingRef }: HeadingRef) {
  const refused = useStore(() => state.controlsRefused);
  const [checking, setChecking] = useState(false);
  const verdict = !controlsEnabled
    ? { tone: "neutral", text: "Read-only: this console was built without MONTE_CONTROLS=1, so it only watches." }
    : refused
      ? { tone: "warning", text: refusalNote(refused) }
      : { tone: "ok", text: "On: this console can change modes and limits." };
  return (
    <Step headingRef={headingRef} title="Controls, and how Stop works" scene={<Scene paint={controls} label="A Stop button being held down" />}>
      <p className={cx("onboarding__verdict", `is-${verdict.tone}`)}>
        {verdict.text}
        {controlsEnabled && refused ? (
          <Button size="sm" variant="ghost" disabled={checking} onClick={async () => { setChecking(true); await recheckControls(); setChecking(false); }}>{checking ? "Checking…" : "Check again"}</Button>
        ) : null}
      </p>
      <ul className="onboarding__list">
        <li><b>Stop</b> is held, not clicked: keep the button down for about a second. From the keyboard it asks first.</li>
        <li><b>Mode and limit changes</b> show what changes and ask before they go.</li>
        <li><b>Stopping and reducing</b> are always allowed, even on data that has gone quiet: they only lower risk.</li>
      </ul>
    </Step>
  );
}

function Alerts({ headingRef }: HeadingRef) {
  const toast = useToast();
  const notify = useStore(() => state.prefs.notify);
  const sounds = useStore(() => state.prefs.sounds);
  return (
    <Step headingRef={headingRef} title="Alerts that reach you" scene={<Scene paint={alerts} label="A bell ringing" />}>
      <p>monte can tell you of a new critical alert, or a lost connection, while it is not in front. The system asks once.</p>
      <div className="onboarding__toggles">
        <Switch checked={notify} onChange={() => void toggleNotifications(toast)}>System notifications</Switch>
        <Switch checked={sounds} onChange={on => { if (on) preloadSounds(); setPref("sounds", on); }}>Sounds for click trading</Switch>
      </div>
      <p className="onboarding__muted">Both stay in Settings → General.</p>
    </Step>
  );
}

const KEYS: { keys: string; label: string }[] = [
  { keys: "mod+k", label: "Search or run a command, from anywhere" },
  { keys: "g o", label: "Back to the overview" },
  { keys: "n", label: "The next strategy that needs attention" },
  { keys: "j", label: "Next strategy (k, the previous one)" },
  { keys: "c", label: "A strategy's controls" },
  { keys: "?", label: "Every shortcut" },
];

function Keys({ headingRef }: HeadingRef) {
  return (
    <Step headingRef={headingRef} title="The keys that matter" scene={<Scene paint={keys} label="Keys being pressed" />}>
      <dl className="onboarding__keys">
        {KEYS.map(key => (
          <div key={key.keys}>
            <dt><KeyCombo keys={key.keys} /></dt>
            <dd>{key.label}</dd>
          </div>
        ))}
      </dl>
      <p className="onboarding__muted">This introduction stays in Settings → General.</p>
    </Step>
  );
}
