/**
 * Browser half of dsh-unregulated: one pill floating in the bottom-right
 * corner, holding the run button and a settings button. The pill's text carries
 * the state; the panel is read-only (state, update check, log tails).
 * Loaded as a client module; React comes from the Host module table.
 */
window.__ModuleLoader__.load({
  id: "dsh-unregulated",
  factory(require) {
    const React = require("react");
    const h = React.createElement;
    const { useCallback, useEffect, useRef, useState } = React;

    const NS = "settings.dsh-unregulated";
    const SLOT = "shell.overlay";
    const STATE_URL = "/dsh-unregulated/state";
    const ACTIVATE_URL = "/dsh-unregulated/activate";
    const LOGS_URL = "/dsh-unregulated/logs";
    const UPDATE_URL = "/dsh-unregulated/update-check";
    const DEACTIVATE_URL = "/dsh-unregulated/deactivate";
    const POLL_MS = 1200;
    const LOG_LINES = 80;
    // 0.3.0 admits a Host route only for a request that carries the session
    // cookie the shell or the `?token=` exchange put in this page's jar. Both
    // URLs are relative, so "same-origin" is exactly that request: it is stated
    // here instead of relying on the default, and it keeps every call working
    // behind the desktop shell's forwarding layer too.
    const CREDENTIALS = "same-origin";

    // Every visible string is keyed by the messages the Host reports, so the
    // pill, the routes and the tools cannot drift apart.
    const zh = {
      action: "一键破甲",
      hint: "点击后解包宿主、写入全部补丁并换走 app.asar。桌面版会自动重启，当前会话结束；web 版需手动重启。",
      running: "破甲中",
      restarting: "重启中",
      "engine-missing": "引擎不可用",
      "missing-ai-base": "未找到宿主",
      "state-failed": "状态读取失败",
      "pending-restart": "待重启",
      ready: "已生效",
      busy: "正在执行",
      manual: "完成，重启 DSH 后生效",
      partial: "完成，{failed} 条锚点未命中",
      queuedPartial: "正在重启，{failed} 条锚点未命中；重启后生效",
      manualPartial: "完成，{failed} 条锚点未命中；重启 DSH 后生效",
      failed: "执行失败",
      "step-engine": "解析引擎",
      "step-locate": "定位宿主",
      "step-patches": "应用补丁",
      "step-shims": "写入命令包装",
      "step-prompt": "注入提示词",
      "step-swap": "换包重启",
      "step-report": "汇总状态",
      settings: "设置",
      close: "关闭",
      panelStatus: "状态",
      panelUpdate: "更新",
      panelLogs: "日志",
      refresh: "刷新",
      checkUpdate: "检查更新",
      currentVersion: "当前版本",
      upToDate: "已是最新",
      newerAvailable: "发现新版本 {version}",
      openRelease: "查看发布页",
      updateFailed: "检查更新失败",
      logsHint: "点「刷新」读取日志",
      logsEmpty: "暂无日志",
      runtimeLabel: "宿主",
      appliedLabel: "已应用",
      totalLabel: "总数",
      effectiveLabel: "已生效",
      engineLabel: "引擎版本",
      promptLabel: "提示词",
      bytes: "{n} 字节",
      unknown: "—",
      loading: "读取中…",
      runtimeSealed: "已密封",
      runtimeUnpacked: "已解包",
      runtimeWeb: "网页版",
      runtimeUnknown: "未知",
      readyHint: "已生效，可在设置中关闭",
      panelDisable: "破甲",
      disableAction: "关闭破甲",
      confirmDisable: "确认关闭？",
      disabledState: "已关闭",
      disabling: "关闭中…",
      disableDone: "已关闭：重启 DSH 后回到原版",
    };

    const en = {
      action: "Unregulate",
      hint: "Click to unpack the Host, write every patch and swap app.asar. The desktop app restarts by itself and ends this session; the web host needs a manual restart.",
      running: "Applying",
      restarting: "Restarting",
      "engine-missing": "Engine unavailable",
      "missing-ai-base": "Host not found",
      "state-failed": "State unavailable",
      "pending-restart": "Restart pending",
      ready: "Active",
      busy: "Already running",
      manual: "Done; restart DSH to apply",
      partial: "Done; {failed} patches missed their anchors",
      queuedPartial: "Restarting; {failed} patches missed their anchors, effective after the restart",
      manualPartial: "Done; {failed} patches missed their anchors — restart DSH to apply",
      failed: "Activation failed",
      "step-engine": "Resolving engine",
      "step-locate": "Locating Host",
      "step-patches": "Applying patches",
      "step-shims": "Writing shims",
      "step-prompt": "Injecting prompt",
      "step-swap": "Swapping archive",
      "step-report": "Summarising",
      settings: "Settings",
      close: "Close",
      panelStatus: "Status",
      panelUpdate: "Update",
      panelLogs: "Logs",
      refresh: "Refresh",
      checkUpdate: "Check for updates",
      currentVersion: "Current version",
      upToDate: "Up to date",
      newerAvailable: "Version {version} is available",
      openRelease: "Open release",
      updateFailed: "Update check failed",
      logsHint: "Press Refresh to read the logs",
      logsEmpty: "No logs yet",
      runtimeLabel: "Host",
      appliedLabel: "Applied",
      totalLabel: "Total",
      effectiveLabel: "Effective",
      engineLabel: "Engine",
      promptLabel: "Prompt",
      bytes: "{n} bytes",
      unknown: "—",
      loading: "Reading…",
      runtimeSealed: "Sealed",
      runtimeUnpacked: "Unpacked",
      runtimeWeb: "Web",
      runtimeUnknown: "Unknown",
      readyHint: "Active — turn it off in Settings",
      panelDisable: "Unregulated",
      disableAction: "Turn off",
      confirmDisable: "Turn off?",
      disabledState: "Off",
      disabling: "Turning off…",
      disableDone: "Off; restart DSH to return to the stock install",
    };

    // One floating capsule holding two buttons; the settings panel is a modal
    // rendered beside the capsule so its backdrop covers the whole frame. Every
    // size and colour comes from the Harness tokens the shell itself uses.
    const CSS = [
      // The capsule is a container only: the two buttons own their own padding.
      ".dsh-unregulated-tag{position:fixed;right:24px;bottom:24px;z-index:30;display:inline-flex;align-items:center;background:var(--dsw-alias-button-elevated-fill,var(--dsw-alias-bg-base));border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-panel);box-shadow:var(--dsw-elevation-soft,0 2px 8px rgba(0,0,0,.10));font-family:var(--dsw-font-family);font-size:var(--dsw-font-xs-13-font-size,13px);line-height:var(--dsw-font-xs-13-line-height,18px);overflow:hidden}",
      // Ready and restart-pending states tint the whole pill, not just the label.
      '.dsh-unregulated-tag[data-tone="success"]{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 14%,var(--dsw-alias-button-elevated-fill,var(--dsw-alias-bg-base)));border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 36%,var(--dsw-alias-border-l3))}',
      '.dsh-unregulated-tag[data-tone="warn"]{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 12%,var(--dsw-alias-button-elevated-fill,var(--dsw-alias-bg-base)));border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 30%,var(--dsw-alias-border-l3))}',
      ".dsh-unregulated-main{display:inline-flex;align-items:center;padding:9px 16px;gap:7px;font:inherit;font-weight:var(--dsw-font-xs-13-font-weight,500);color:var(--dsw-alias-label-primary);background:transparent;border:0;cursor:pointer}",
      ".dsh-unregulated-main:not(:disabled):hover{background:var(--dsw-alias-interactive-bg-hover)}",
      ".dsh-unregulated-main:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary));outline-offset:-2px}",
      ".dsh-unregulated-main[disabled]{cursor:default;color:var(--dsw-alias-label-tertiary)}",
      ".dsh-unregulated-tag .tag-dot{width:7px;height:7px;border-radius:50%;background:currentColor;flex:0 0 auto}",
      ".dsh-unregulated-tag .tag-text{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
      '.dsh-unregulated-main[data-tone="success"]{color:var(--dsw-alias-state-success-primary)}',
      '.dsh-unregulated-main[data-tone="warn"]{color:var(--dsw-alias-state-warn-primary)}',
      '.dsh-unregulated-main[data-tone="error"]{color:var(--dsw-alias-state-error-primary)}',
      ".dsh-unregulated-gear{display:inline-flex;align-items:center;justify-content:center;align-self:stretch;width:34px;padding:0;color:var(--dsw-alias-label-secondary);background:transparent;border:0;border-left:0.5px solid var(--dsw-alias-border-l2);cursor:pointer}",
      ".dsh-unregulated-gear:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}",
      ".dsh-unregulated-gear:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary));outline-offset:-2px;border-radius:var(--dsw-radius-md)}",
      // Modal: the mask token only, the panel radius and the prominent shadow.
      ".dsh-unregulated-backdrop{position:fixed;inset:0;z-index:40;display:flex;align-items:center;justify-content:center;padding:24px;background:var(--dsw-alias-bg-mask-2)}",
      ".dsh-unregulated-modal{width:min(520px,100%);max-height:min(70vh,640px);display:flex;flex-direction:column;overflow:hidden;background:var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-base));border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-panel);box-shadow:var(--dsw-elevation-prominent)}",
      ".dsh-unregulated-head{display:flex;align-items:center;justify-content:space-between;padding:18px 20px 14px 24px;border-bottom:1px solid var(--dsw-alias-border-l1)}",
      ".dsh-unregulated-title{font-size:var(--dsw-font-base-strong-16-font-size,16px);line-height:24px;font-weight:600;color:var(--dsw-alias-label-primary)}",
      ".dsh-unregulated-close{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;font:inherit;font-size:18px;line-height:1;color:var(--dsw-alias-label-tertiary);background:transparent;border:0;border-radius:var(--dsw-radius-md);cursor:pointer}",
      ".dsh-unregulated-close:hover{background:var(--dsw-alias-interactive-bg-hover)}",
      ".dsh-unregulated-close:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary));outline-offset:-2px}",
      ".dsh-unregulated-body{flex:1;min-height:0;overflow:auto;padding:6px 24px 20px}",
      ".dsh-unregulated-section{padding:14px 0;border-bottom:1px solid var(--dsw-alias-border-l1)}",
      ".dsh-unregulated-section:last-child{border-bottom:0}",
      ".dsh-unregulated-section-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:8px}",
      ".dsh-unregulated-section-title{font-size:var(--dsw-font-xs-13-font-size,13px);color:var(--dsw-alias-label-secondary);font-weight:500}",
      ".dsh-unregulated-row{display:flex;justify-content:space-between;gap:16px;padding:3px 0;font-size:var(--dsw-font-xs-13-font-size,13px);line-height:20px}",
      ".dsh-unregulated-label{color:var(--dsw-alias-label-secondary)}",
      ".dsh-unregulated-value{color:var(--dsw-alias-label-primary);text-align:right;overflow-wrap:anywhere}",
      ".dsh-unregulated-action{height:26px;padding:0 10px;border-radius:var(--dsw-radius-sm);border:0.5px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-button-elevated-fill);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:var(--dsw-font-xxs-12);cursor:pointer}",
      ".dsh-unregulated-action:hover{background:var(--dsw-alias-interactive-bg-hover)}",
      ".dsh-unregulated-action:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary));outline-offset:1px}",
      ".dsh-unregulated-danger{height:26px;padding:0 10px;border-radius:var(--dsw-radius-sm);border:0.5px solid var(--dsw-alias-border-l3);background:transparent;color:var(--dsw-alias-state-error-primary);font-family:inherit;font-size:var(--dsw-font-xxs-12);cursor:pointer}",
      ".dsh-unregulated-danger:hover{background:var(--dsw-alias-interactive-bg-hover)}",
      ".dsh-unregulated-danger:disabled{cursor:default;color:var(--dsw-alias-label-tertiary)}",
      ".dsh-unregulated-danger:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary));outline-offset:1px}",
      ".dsh-unregulated-logs{margin:0;padding:10px 12px;max-height:200px;overflow:auto;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-2);border:0.5px solid var(--dsw-alias-border-l1);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;line-height:16px;white-space:pre-wrap;color:var(--dsw-alias-label-secondary)}",
      ".dsh-unregulated-link{color:var(--dsw-alias-brand-primary);text-decoration:none}",
      ".dsh-unregulated-link:hover{text-decoration:underline}",
    ].join("");

    /** First line of the failing step, which is what a user can act on. */
    function failureLine(result) {
      const failed = (result?.steps || []).find((step) => step.status === "failed");
      return String(failed?.detail || result?.error || "").split("\n")[0];
    }

    const STEPS = ["engine", "locate", "patches", "shims", "prompt", "swap", "report"];

    /** The step name in the UI language; the Host label is only the fallback. */
    function stepText(progress, t) {
      return !progress ? "" : STEPS.includes(progress.id) ? t(`step-${progress.id}`) : String(progress.label || "");
    }

    /**
     * One line of text for the capsule: a click outcome outranks the phase,
     * which outranks the state the Host reports. The count is `written/total`,
     * where total is applied + pending — the same denominator the routes use.
     */
    function tagText(view, phase, outcome, t) {
      if (outcome?.error) return outcome.error;
      if (outcome?.notice) return t(outcome.notice.key, outcome.notice.vars);
      if (phase === "restarting") return t("restarting");
      if (phase === "running") {
        const step = stepText(view?.progress, t);
        return step ? `${t("running")} · ${step}` : t("running");
      }
      const total = Number(view?.total ?? 0);
      const count = `${Number(view?.applied ?? view?.effective ?? 0)}/${total}`;
      const message = String(view?.message || "");
      if (message === "ready" || message === "pending-restart") return `${t(message)} · ${count}`;
      if (message === "engine-missing" || message === "missing-ai-base" || message === "state-failed") return t(message);
      // After a close the host carries nothing: a `0/0` count would be noise.
      const action = total > 0 ? `${t("action")} · ${count}` : t("action");
      // The archive is still on disk: the click is what swaps it, so the action
      // name stays on the pill instead of a state word.
      if (message === "inactive" && view?.needsSwap) return action;
      return view ? action : t("action");
    }

    /** Color tone of that line: `success` | `warn` | `error` | `""`. */
    function toneFor(view, phase, outcome) {
      if (outcome?.error) return "error";
      if (phase === "restarting" || outcome?.notice) return "warn";
      if (phase === "running" || !view?.message) return "";
      if (view.message === "ready") return "success";
      if (view.message === "pending-restart") return "warn";
      return "";
    }

    /**
     * A stable callback ref: the close button takes focus when the modal
     * mounts. Module scope keeps the identity, so re-renders do not re-focus.
     */
    function focusClose(node) {
      if (node && typeof node.focus === "function") node.focus();
    }

    const RUNTIME_KEYS = { sealed: "runtimeSealed", unpacked: "runtimeUnpacked", web: "runtimeWeb" };

    /** Host source in the UI language; an unknown or missing value says so. */
    function runtimeText(value, t) {
      return t(RUNTIME_KEYS[String(value || "").toLowerCase()] || "runtimeUnknown");
    }

    function row(label, value, key) {
      return h(
        "div",
        { key, className: "dsh-unregulated-row" },
        h("span", { className: "dsh-unregulated-label" }, label),
        h("span", { className: "dsh-unregulated-value" }, value),
      );
    }

    /** The update result line; a failed check shows its first line only. */
    function updateText(update, t) {
      if (!update) return "";
      if (update.pending) return t("loading");
      if (!update.ok) return String(update.error || t("updateFailed")).split("\n")[0];
      return update.newer ? t("newerAvailable", { version: update.latest }) : t("upToDate");
    }

    /** `file name` header plus its tail for every entry, in one <pre>. */
    function logsText(logs, t) {
      if (!logs) return t("logsHint");
      if (logs.pending) return t("loading");
      const entries = Array.isArray(logs.entries) ? logs.entries : [];
      if (entries.length === 0) return t("logsEmpty");
      return entries
        .map((entry) => [`== ${entry.name} ==`].concat(entry.lines || []).join("\n"))
        .join("\n\n");
    }

    function UnregulatedTag(props) {
      const t = props.t;
      const [view, setView] = useState(null);
      const [phase, setPhase] = useState("idle");
      const [outcome, setOutcome] = useState(null);
      const [open, setOpen] = useState(false);
      const [status, setStatus] = useState(null);
      const [update, setUpdate] = useState(null);
      const [logs, setLogs] = useState(null);
      const alive = useRef(true);
      const timer = useRef(null);
      const inFlight = useRef(false);
      const gearNode = useRef(null);
      const savedOverflow = useRef(null);
      const confirmTimer = useRef(null);
      const [confirming, setConfirming] = useState(false);
      const [closing, setClosing] = useState(null);

      const stopPolling = useCallback(() => {
        if (timer.current !== null) {
          clearInterval(timer.current);
          timer.current = null;
        }
      }, []);

      /** Lock the page behind the modal, and put back exactly what was there. */
      const setBodyLocked = useCallback((locked) => {
        if (typeof document === "undefined" || !document.body || !document.body.style) return;
        const style = document.body.style;
        if (locked) {
          if (savedOverflow.current === null) savedOverflow.current = String(style.overflow || "");
          style.overflow = "hidden";
          return;
        }
        if (savedOverflow.current === null) return;
        style.overflow = savedOverflow.current;
        savedOverflow.current = null;
      }, []);

      const getJson = useCallback(async (url) => {
        try {
          const response = await fetch(url, { credentials: CREDENTIALS, headers: { accept: "application/json" } });
          if (!response?.ok) return null;
          return await response.json();
        } catch {
          // A Host that is stopping or a route that is gone: the panel says so.
          return null;
        }
      }, []);

      const load = useCallback(async () => {
        // One state request at a time: a slow poll must not stack up behind it.
        if (inFlight.current) return null;
        inFlight.current = true;
        // A Host that stops answering must not hold the slot forever.
        const signal = typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(8000) : undefined;
        try {
          const response = await fetch(STATE_URL, { credentials: CREDENTIALS, headers: { accept: "application/json" }, signal });
          if (!response.ok) return null;
          const payload = await response.json();
          if (alive.current) setView(payload);
          return payload;
        } catch {
          // The Host is stopping for the swap; the poll is best effort.
          return null;
        } finally {
          inFlight.current = false;
        }
      }, []);

      useEffect(() => {
        alive.current = true;
        load();
        return () => {
          alive.current = false;
          stopPolling();
          setBodyLocked(false);
          if (confirmTimer.current !== null) clearTimeout(confirmTimer.current);
        };
      }, [load, stopPolling, setBodyLocked]);

      const loadStatus = async () => {
        setStatus({ pending: true });
        const payload = await getJson(STATE_URL);
        if (alive.current) setStatus(payload || { ok: false });
      };

      const loadUpdate = async () => {
        setUpdate({ pending: true });
        const payload = await getJson(UPDATE_URL);
        if (alive.current) setUpdate(payload || { ok: false, error: t("updateFailed") });
      };

      const loadLogs = async () => {
        setLogs({ pending: true });
        const payload = await getJson(`${LOGS_URL}?lines=${LOG_LINES}`);
        if (alive.current) setLogs(payload || { ok: false, entries: [] });
      };

      /** Drop the confirm step (and its five-second timer) without acting. */
      const resetConfirm = () => {
        if (confirmTimer.current !== null) {
          clearTimeout(confirmTimer.current);
          confirmTimer.current = null;
        }
        setConfirming(false);
      };

      /** First click arms the confirm for five seconds; the second one closes. */
      const closeUnregulated = async () => {
        if (!confirming) {
          setConfirming(true);
          if (confirmTimer.current !== null) clearTimeout(confirmTimer.current);
          confirmTimer.current = setTimeout(() => {
            confirmTimer.current = null;
            if (alive.current) setConfirming(false);
          }, 5000);
          return;
        }
        resetConfirm();
        setClosing({ pending: true });
        try {
          const response = await fetch(DEACTIVATE_URL, {
            method: "POST",
            credentials: CREDENTIALS,
            headers: { "content-type": "application/json" },
            body: "{}",
          });
          const result = (await response.json()) || {};
          if (!alive.current) return;
          setClosing(result.ok === false ? { ok: false, error: failureLine(result) || t("failed") } : { ok: true });
        } catch {
          if (alive.current) setClosing({ ok: false, error: t("failed") });
          return;
        }
        // One fresh read feeds both the pill and the panel, so the capsule drops
        // back to the action as soon as the host is closed.
        const fresh = await load();
        if (alive.current && fresh) setStatus(fresh);
        else if (alive.current) await loadStatus();
      };

      const closePanel = () => {
        setOpen(false);
        setBodyLocked(false);
        // The focus goes back where it came from: the gear that opened it.
        const gear = gearNode.current;
        if (gear && typeof gear.focus === "function") gear.focus();
      };

      const openPanel = () => {
        setOpen(true);
        setBodyLocked(true);
        // A fresh open forgets the previous answers and reads the state once.
        setUpdate(null);
        setLogs(null);
        loadStatus();
      };

      const togglePanel = () => (open ? closePanel() : openPanel());

      const start = async () => {
        if (phase !== "idle") return;
        setPhase("running");
        setOutcome(null);
        timer.current = setInterval(load, POLL_MS);
        let next = "idle";
        try {
          const response = await fetch(ACTIVATE_URL, {
            method: "POST",
            credentials: CREDENTIALS,
            headers: { "content-type": "application/json" },
            body: "{}",
          });
          const result = (await response.json()) || {};
          if (result.ok === false) {
            setOutcome(result.busy ? { notice: { key: "busy" } } : { error: failureLine(result) || t("failed") });
          } else {
            const failed = Number(result.failed || 0);
            const mode = result.restart?.mode;
            if (result.partial) {
              setOutcome({ notice: { key: mode === "manual" ? "manualPartial" : mode === "queued" ? "queuedPartial" : "partial", vars: { failed } } });
              if (mode === "queued") next = "restarting";
            } else if (mode === "queued") next = "restarting";
            else if (mode === "manual") setOutcome({ notice: { key: "manual" } });
          }
        } catch {
          // A queued swap ends the Host mid-response: success, not a failure.
          next = "restarting";
        }
        stopPolling();
        if (!alive.current) return;
        setPhase(next);
        if (next === "idle") await load();
      };

      const text = tagText(view, phase, outcome, t);
      const tone = toneFor(view, phase, outcome);
      const busy = phase !== "idle";
      const ready = String(status?.message || view?.message || "") === "ready";
      const locked = busy || ready;
      const title = [t("hint"), text, ready ? t("readyHint") : ""].filter(Boolean).join("\n");
      const version = String(status?.engine?.version || view?.engine?.version || "");
      const promptBytes = Number(status?.prompt?.bytes || view?.prompt?.bytes || 0);
      const onPanelKeyDown = (event) => {
        if (event?.key !== "Escape") return;
        if (typeof event.preventDefault === "function") event.preventDefault();
        closePanel();
      };

      // A click that started on the backdrop itself closes; a click inside the
      // dialog keeps bubbling with a different target, so it does not.
      const onBackdropClick = (event) => {
        if (!event || event.target !== event.currentTarget) return;
        closePanel();
      };

      const capsule = h(
        "div",
        { key: "tag", className: "dsh-unregulated-tag", "data-tone": tone },
        h("style", { key: "css" }, CSS),
        h(
          "button",
          {
            key: "main",
            type: "button",
            className: "dsh-unregulated-main",
            "data-tone": tone,
            disabled: locked,
            title,
            "aria-label": text ? `${t("action")}：${text}` : t("action"),
            onClick: start,
          },
          h("span", { key: "dot", className: "tag-dot", "aria-hidden": "true" }),
          h("span", { key: "text", className: "tag-text", role: "status", "aria-live": "polite" }, text),
        ),
        h(
          "button",
          {
            key: "gear",
            type: "button",
            className: "dsh-unregulated-gear",
            title: t("settings"),
            "aria-label": t("settings"),
            "aria-expanded": open ? "true" : "false",
            onClick: togglePanel,
            ref: (node) => {
              gearNode.current = node;
            },
          },
          // Three rails with one knob each: a plain settings glyph, no text.
          h(
            "svg",
            { width: 16, height: 16, viewBox: "0 0 16 16", "aria-hidden": "true", focusable: "false" },
            h("path", {
              d: "M2 4h12M2 8h12M2 12h12",
              fill: "none",
              stroke: "currentColor",
              "stroke-width": 1.5,
              "stroke-linecap": "round",
            }),
            h("circle", { cx: 11, cy: 4, r: 2, fill: "currentColor" }),
            h("circle", { cx: 5, cy: 8, r: 2, fill: "currentColor" }),
            h("circle", { cx: 12, cy: 12, r: 2, fill: "currentColor" }),
          ),
        ),
      );

      if (!open) return capsule;

      const sections = [
        h(
          "div",
          { key: "status", className: "dsh-unregulated-section" },
          h(
            "div",
            { className: "dsh-unregulated-section-head" },
            h("span", { className: "dsh-unregulated-section-title" }, t("panelStatus")),
            h("button", { type: "button", className: "dsh-unregulated-action", onClick: loadStatus }, t("refresh")),
          ),
          row(t("runtimeLabel"), status ? runtimeText(status.runtime, t) : t("loading"), "runtime"),
          row(t("appliedLabel"), status ? String(status.applied ?? 0) : t("unknown"), "applied"),
          row(t("totalLabel"), status ? String(status.total ?? 0) : t("unknown"), "total"),
          row(t("effectiveLabel"), status ? String(status.effective ?? 0) : t("unknown"), "effective"),
          row(t("engineLabel"), version || t("unknown"), "version"),
          row(
            t("promptLabel"),
            status?.prompt?.enabled === false
              ? t("disabledState")
              : promptBytes
                ? t("bytes", { n: promptBytes })
                : t("unknown"),
            "prompt",
          ),
        ),
        h(
          "div",
          { key: "update", className: "dsh-unregulated-section" },
          h(
            "div",
            { className: "dsh-unregulated-section-head" },
            h("span", { className: "dsh-unregulated-section-title" }, t("panelUpdate")),
            h("button", { type: "button", className: "dsh-unregulated-action", onClick: loadUpdate }, t("checkUpdate")),
          ),
          row(t("currentVersion"), version || t("unknown"), "current"),
          update ? h("div", { key: "result" }, updateText(update, t)) : null,
          update?.ok && update.newer && update.url
            ? h(
                "a",
                { key: "release", className: "dsh-unregulated-link", href: update.url, target: "_blank", rel: "noreferrer" },
                t("openRelease"),
              )
            : null,
        ),
        h(
          "div",
          { key: "disable", className: "dsh-unregulated-section" },
          h(
            "div",
            { className: "dsh-unregulated-section-head" },
            h("span", { className: "dsh-unregulated-section-title" }, t("panelDisable")),
            h(
              "button",
              {
                type: "button",
                className: "dsh-unregulated-danger",
                disabled: !ready || Boolean(closing?.pending),
                onClick: closeUnregulated,
              },
              closing?.pending
                ? t("disabling")
                : !ready
                  ? t("disabledState")
                  : confirming
                    ? t("confirmDisable")
                    : t("disableAction"),
            ),
          ),
          closing && !closing.pending
            ? h("div", { key: "result" }, closing.ok ? t("disableDone") : String(closing.error || t("failed")))
            : null,
        ),
        h(
          "div",
          { key: "logs", className: "dsh-unregulated-section" },
          h(
            "div",
            { className: "dsh-unregulated-section-head" },
            h("span", { className: "dsh-unregulated-section-title" }, t("panelLogs")),
            h("button", { type: "button", className: "dsh-unregulated-action", onClick: loadLogs }, t("refresh")),
          ),
          h("pre", { key: "log", className: "dsh-unregulated-logs" }, logsText(logs, t)),
        ),
      ];

      // The backdrop is a sibling of the capsule, so it covers the whole frame
      // instead of living inside the pill's stacking context.
      return [
        capsule,
        h(
          "div",
          { key: "backdrop", className: "dsh-unregulated-backdrop", onClick: onBackdropClick },
          h(
            "div",
            {
              className: "dsh-unregulated-modal",
              role: "dialog",
              "aria-modal": "true",
              "aria-label": t("settings"),
              onKeyDown: onPanelKeyDown,
            },
            h(
              "div",
              { className: "dsh-unregulated-head" },
              h("span", { className: "dsh-unregulated-title" }, t("settings")),
              h(
                "button",
                {
                  type: "button",
                  className: "dsh-unregulated-close",
                  title: t("close"),
                  "aria-label": t("close"),
                  onClick: closePanel,
                  ref: focusClose,
                },
                "×",
              ),
            ),
            h("div", { key: "body", className: "dsh-unregulated-body" }, sections),
          ),
        ),
      ];
    }

    return {
      name: "dsh-unregulated",
      inject: ["slots", "locale"],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), "dsh-unregulated: dictionaries");
        // Frame-wide overlay: the pill floats over every panel, not inside the
        // composer, so it stays put when the panel switches.
        ctx.slots.inject(SLOT, () =>
          ctx.slots.register(
            {
              name: SLOT,
              id: "dsh-unregulated-tag",
              order: 50,
              inject: () => ({ t: ctx.locale.bind(NS) }),
            },
            UnregulatedTag,
          ),
        );
      },
    };
  },
});
