import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const SOURCE = readFileSync(new URL("../client.js", import.meta.url), "utf8");
const STATE_URL = "/dsh-unregulated/state";
const ACTIVATE_URL = "/dsh-unregulated/activate";

function noop() {}

function reactStub() {
  return {
    createElement: () => null,
    useState: () => [null, noop],
    useEffect: noop,
    useCallback: (fn) => fn,
    useRef: (value) => ({ current: value }),
  };
}

/** Evaluate client.js with the browser globals it reads passed in as parameters. */
function loadClient(stubs = {}) {
  let registration = null;
  const windowStub = {
    __ModuleLoader__: {
      load(entry) {
        registration = entry;
      },
    },
  };
  new Function("window", "document", "fetch", "setInterval", "clearInterval", "setTimeout", "clearTimeout", SOURCE)(
    windowStub,
    stubs.document,
    stubs.fetch || (async () => ({ ok: false, json: async () => ({}) })),
    stubs.setInterval || (() => 0),
    stubs.clearInterval || noop,
    stubs.setTimeout || globalThis.setTimeout.bind(globalThis),
    stubs.clearTimeout || globalThis.clearTimeout.bind(globalThis),
  );
  assert.ok(registration, "client.js registers a lazy factory");
  return registration;
}

function loadPlugin() {
  const registration = loadClient();
  const React = reactStub();
  return {
    registration,
    plugin: registration.factory((name) => {
      if (name === "react") return React;
      throw new Error(`unexpected require("${name}")`);
    }),
  };
}

const rawTextOf = (node) => {
  if (node === null || node === undefined || node === false) return "";
  if (Array.isArray(node)) return node.map(rawTextOf).join("");
  if (typeof node === "string" || typeof node === "number") return String(node);
  return (node.children || []).map(rawTextOf).join("");
};

/** Visible text: a `<style>` child is CSS, not a label, so it is skipped. */
const textOf = (node) => {
  if (node === null || node === undefined || node === false) return "";
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (node.type === "style") return "";
  return (node.children || []).map(textOf).join("");
};

function findByClass(node, className) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findByClass(child, className);
      if (hit) return hit;
    }
    return null;
  }
  if (!node || typeof node !== "object") return null;
  if (String(node.props?.className || "") === className) return node;
  for (const child of node.children || []) {
    const hit = findByClass(child, className);
    if (hit) return hit;
  }
  return null;
}

function findAll(node, predicate, found = []) {
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, found);
    return found;
  }
  if (!node || typeof node !== "object") return found;
  if (predicate(node)) found.push(node);
  for (const child of node.children || []) findAll(child, predicate, found);
  return found;
}

function findByType(node, type) {
  return findAll(node, (child) => child.type === type)[0] || null;
}

const settle = async (rounds = 3) => {
  for (let index = 0; index < rounds; index += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

/**
 * Mount the pill with a stateful React stand-in: hooks keep their slot order,
 * state updates land in the slots, and a render reads them back.
 */
function setup(options = {}) {
  const effects = [];
  // React runs effect cleanups on unmount; the stand-in keeps them for the test.
  const cleanups = [];
  const slots = [];
  let cursor = 0;
  let component = null;
  let zh = null;
  let en = null;
  let mounted = false;

  const React = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState(initial) {
      const index = cursor;
      cursor += 1;
      if (!(index in slots)) slots[index] = initial;
      return [
        slots[index],
        (next) => {
          slots[index] = typeof next === "function" ? next(slots[index]) : next;
        },
      ];
    },
    useRef(initial) {
      const index = cursor;
      cursor += 1;
      if (!(index in slots)) slots[index] = { current: initial };
      return slots[index];
    },
    useCallback(fn) {
      cursor += 1;
      return fn;
    },
    useEffect(fn) {
      const index = cursor;
      cursor += 1;
      if (!mounted) effects[index] = fn;
    },
  };

  const interpolate = (text, vars) =>
    String(text).replace(/\{(\w+)\}/g, (match, key) => (vars && key in vars ? String(vars[key]) : match));
  const t = (key, vars) => {
    const dictionary = options.lang === "en" ? en : zh;
    assert.ok(dictionary && key in dictionary, `the dictionary carries ${key}`);
    return interpolate(dictionary[key], vars);
  };

  const plugin = loadClient({ ...options }).factory((name) => {
    if (name === "react") return React;
    throw new Error(`unexpected require("${name}")`);
  });
  plugin.apply({
    effect(factory) {
      return factory();
    },
    locale: {
      register(namespace, dictionaries) {
        assert.equal(namespace, "settings.dsh-unregulated");
        zh = dictionaries.zh;
        en = dictionaries.en;
        return noop;
      },
      bind: () => t,
    },
    slots: {
      inject(_key, callback) {
        return callback();
      },
      register(_options, registered) {
        component = registered;
        return noop;
      },
    },
  });

  const render = () => {
    cursor = 0;
    const tree = component({ t });
    if (!mounted) {
      mounted = true;
      for (const effect of effects) if (effect) cleanups.push(effect());
    }
    return tree;
  };

  const byClass = (tree, className) =>
    findAll(tree, (node) => node.props?.className === className)[0] || null;

  const unmount = () => {
    for (const cleanup of cleanups.splice(0)) if (typeof cleanup === "function") cleanup();
  };

  return {
    plugin,
    render,
    dict: () => zh,
    other: () => en,
    // The capsule text: `written/total` after the label, live region included.
    text: (tree) => textOf(byClass(tree, "tag-text")),
    buttons: (tree) => findAll(tree, (node) => node.type === "button"),
    // The run button comes first; the settings gear follows it.
    button: (tree) => byClass(tree, "dsh-unregulated-main"),
    gear: (tree) => byClass(tree, "dsh-unregulated-gear"),
    panel: (tree) => byClass(tree, "dsh-unregulated-modal"),
    backdrop: (tree) => byClass(tree, "dsh-unregulated-backdrop"),
    tone: (tree) => byClass(tree, "dsh-unregulated-main")?.props["data-tone"],
    css: (tree) => rawTextOf(findByType(tree, "style")),
    unmount,
  };
}

/** A harness whose `GET /state` answers `view` and whose activate answers `result`. */
function viewHarness(view, result = { ok: true }, extra = {}) {
  const calls = [];
  const harness = setup({
    fetch: async (url) => {
      calls.push(url);
      if (url === STATE_URL) return { ok: true, json: async () => view };
      return { ok: true, json: async () => result };
    },
    ...extra,
  });
  return { harness, calls };
}

test("the client module registers under the package name", () => {
  const { registration } = loadPlugin();
  assert.equal(registration.id, "dsh-unregulated");
  assert.equal(typeof registration.factory, "function");
});

test("the client plugin waits for slots and locale", () => {
  const { plugin } = loadPlugin();
  assert.equal(plugin.name, "dsh-unregulated");
  assert.deepEqual(plugin.inject, ["slots", "locale"]);
  assert.equal(typeof plugin.apply, "function");
});

test("apply registers the dictionary and one tag in the frame-wide overlay", () => {
  const { plugin } = loadPlugin();
  const labels = [];
  const registered = [];
  let injectedSlot = null;
  const ctx = {
    effect(factory, label) {
      labels.push(label);
      return factory();
    },
    locale: {
      register(namespace, dictionaries) {
        assert.equal(namespace, "settings.dsh-unregulated");
        assert.ok(dictionaries.zh.action.startsWith("一键破甲"));
        assert.equal(typeof dictionaries.en.action, "string");
        return () => {};
      },
      bind: (namespace) => (key) => `${namespace}:${key}`,
    },
    slots: {
      inject(key, callback) {
        injectedSlot = key;
        return callback();
      },
      register(options, component) {
        registered.push({ options, component });
        return () => {};
      },
    },
  };
  plugin.apply(ctx);
  assert.equal(injectedSlot, "shell.overlay");
  assert.equal(registered.length, 1);
  const [{ options, component }] = registered;
  assert.equal(options.name, "shell.overlay");
  assert.equal(options.id, "dsh-unregulated-tag");
  assert.equal(options.order, 50);
  assert.equal(typeof component, "function");
  const props = options.inject();
  assert.equal(props.t("action"), "settings.dsh-unregulated:action");
  assert.ok(labels.includes("dsh-unregulated: dictionaries"));
});

test("both dictionaries carry the same keys, including every Host message", () => {
  const { plugin } = loadPlugin();
  let zh = null;
  let en = null;
  plugin.apply({
    effect: (factory) => factory(),
    locale: {
      register: (_namespace, dictionaries) => {
        zh = dictionaries.zh;
        en = dictionaries.en;
        return noop;
      },
      bind: () => noop,
    },
    slots: { inject: (_key, callback) => callback(), register: () => noop },
  });
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort());
  for (const key of ["engine-missing", "missing-ai-base", "state-failed", "pending-restart", "ready", "busy", "manual", "partial", "queuedPartial", "manualPartial"]) {
    assert.equal(typeof zh[key], "string", `zh.${key} exists`);
    assert.equal(typeof en[key], "string", `en.${key} exists`);
  }
  for (const step of ["engine", "locate", "patches", "shims", "prompt", "swap", "report"]) {
    assert.equal(typeof zh[`step-${step}`], "string", `zh.step-${step} exists`);
    assert.equal(typeof en[`step-${step}`], "string", `en.step-${step} exists`);
  }
  for (const key of ["action", "hint", "running", "restarting"]) {
    assert.equal(typeof zh[key], "string", `zh.${key} exists`);
  }
});

test("one pill holds the run button and the settings gear", async () => {
  const { harness } = viewHarness({ message: "inactive", applied: 0, total: 60, effective: 0 });
  harness.render();
  await settle();
  const tree = harness.render();
  assert.equal(tree.type, "div", "the slot renders one capsule container");
  assert.equal(tree.props.className, "dsh-unregulated-tag");
  assert.equal(findByClass(tree, "status"), null, "there is no separate status node");
  const buttons = harness.buttons(tree);
  assert.equal(buttons.length, 2, "exactly two buttons: run and settings");
  assert.deepEqual(buttons.map((node) => node.props.className), ["dsh-unregulated-main", "dsh-unregulated-gear"]);
  assert.equal(buttons[1].props["aria-label"], "设置");
  assert.equal(buttons[1].props.title, "设置");
  assert.equal(buttons[1].props["aria-expanded"], "false");
  const spans = findAll(harness.button(tree), (node) => node.type === "span");
  assert.deepEqual(spans.map((node) => node.props.className), ["tag-dot", "tag-text"]);
  assert.equal(spans[0].props["aria-hidden"], "true");
  assert.equal(spans[1].props.role, "status");
  assert.equal(spans[1].props["aria-live"], "polite");
  assert.equal(textOf(spans[0]), "", "the dot carries no text");
  assert.equal(harness.panel(tree), null, "the panel is closed until the gear is used");
});

test("the capsule text merges the action and the state", async () => {
  const cases = [
    ["idle", null, "一键破甲"],
    ["inactive", { message: "inactive", applied: 0, total: 60, effective: 0 }, "一键破甲 · 0/60"],
    ["ready", { message: "ready", applied: 60, total: 60, effective: 60 }, "已生效 · 60/60"],
    ["pending-restart", { message: "pending-restart", applied: 60, total: 60, effective: 0 }, "待重启 · 60/60"],
    ["engine-missing", { message: "engine-missing", applied: 0, total: 0, effective: 0 }, "引擎不可用"],
    ["missing-ai-base", { message: "missing-ai-base", applied: 0, total: 0, effective: 0 }, "未找到宿主"],
    ["state-failed", { message: "state-failed", applied: 0, total: 0, effective: 0 }, "状态读取失败"],
  ];
  for (const [name, view, expected] of cases) {
    const harness = view
      ? viewHarness(view).harness
      : setup({ fetch: async () => ({ ok: false, json: async () => ({}) }) });
    harness.render();
    await settle();
    assert.equal(harness.text(harness.render()), expected, `state ${name}`);
    assert.equal(textOf(harness.button(harness.render())), expected, `state ${name} is the button's own text`);
  }
});

test("a run in flight names the step inside the capsule", async () => {
  const harness = setup({
    fetch: async (url) => {
      if (url === STATE_URL) {
        return {
          ok: true,
          json: async () => ({ message: "inactive", applied: 0, total: 60, effective: 0, progress: { id: "patches", label: "应用补丁" } }),
        };
      }
      return new Promise(() => {});
    },
  });
  harness.render();
  await settle();
  harness.button(harness.render()).props.onClick();
  await settle();
  const tree = harness.render();
  assert.equal(harness.text(tree), "破甲中 · 应用补丁");
  assert.equal(harness.button(tree).props.disabled, true, "a running pill cannot be clicked again");
  assert.equal(harness.button(tree).props.title.includes("应用补丁"), true);
});

test("a run without a published step falls back to the plain running text", async () => {
  const harness = setup({
    fetch: async (url) => {
      if (url === STATE_URL) return { ok: true, json: async () => ({ message: "inactive", applied: 0, total: 60, effective: 0 }) };
      return new Promise(() => {});
    },
  });
  harness.render();
  await settle();
  harness.button(harness.render()).props.onClick();
  await settle();
  assert.equal(harness.text(harness.render()), "破甲中");
});

test("the running step name follows the UI language", async () => {
  const harness = setup({
    lang: "en",
    fetch: async (url) => {
      if (url === STATE_URL) {
        return {
          ok: true,
          json: async () => ({ message: "inactive", applied: 0, total: 60, effective: 0, progress: { id: "patches", label: "应用补丁" } }),
        };
      }
      return new Promise(() => {});
    },
  });
  harness.render();
  await settle();
  harness.button(harness.render()).props.onClick();
  await settle();
  assert.equal(harness.text(harness.render()), "Applying · Applying patches");
});

test("an unknown step id falls back to the label the Host sends", async () => {
  const harness = setup({
    fetch: async (url) => {
      if (url === STATE_URL) {
        return {
          ok: true,
          json: async () => ({ message: "inactive", applied: 0, total: 60, effective: 0, progress: { id: "custom", label: "自定义步" } }),
        };
      }
      return new Promise(() => {});
    },
  });
  harness.render();
  await settle();
  harness.button(harness.render()).props.onClick();
  await settle();
  assert.equal(harness.text(harness.render()), "破甲中 · 自定义步");
});

test("the tone follows the state", async () => {
  const ready = viewHarness({ message: "ready", applied: 60, total: 60, effective: 60 });
  ready.harness.render();
  await settle();
  assert.equal(ready.harness.tone(ready.harness.render()), "success");

  const pending = viewHarness({ message: "pending-restart", applied: 60, total: 60, effective: 0 });
  pending.harness.render();
  await settle();
  assert.equal(pending.harness.tone(pending.harness.render()), "warn");

  const unavailable = viewHarness({ message: "state-failed", applied: 0, total: 0, effective: 0 });
  unavailable.harness.render();
  await settle();
  assert.equal(unavailable.harness.tone(unavailable.harness.render()), "");
  assert.equal(unavailable.harness.text(unavailable.harness.render()), "状态读取失败");
  assert.notEqual(unavailable.harness.text(unavailable.harness.render()), "一键破甲 · 0/0");
});

test("a pending swap keeps the action name, a pending restart names the wait", async () => {
  const swap = viewHarness({ message: "inactive", applied: 0, total: 60, effective: 0, needsSwap: true });
  swap.harness.render();
  await settle();
  assert.equal(swap.harness.text(swap.harness.render()), "一键破甲 · 0/60", "the click is what swaps the archive");
  assert.equal(swap.harness.button(swap.harness.render()).props.disabled, false);

  const restart = viewHarness({ message: "pending-restart", applied: 60, total: 60, effective: 0, pendingRestart: true, needsSwap: false });
  restart.harness.render();
  await settle();
  assert.equal(restart.harness.text(restart.harness.render()), "待重启 · 60/60", "the archive is gone, only the restart is left");
});

test("pending-restart wins if a Host reports both flags", async () => {
  const { harness } = viewHarness({ message: "pending-restart", applied: 60, total: 60, effective: 0, pendingRestart: true, needsSwap: true });
  harness.render();
  await settle();
  assert.equal(harness.text(harness.render()), "待重启 · 60/60");
  assert.equal(harness.tone(harness.render()), "warn");
});

test("clicking a pending-restart pill starts the run and lands in restarting", async () => {
  const calls = [];
  const harness = setup({
    fetch: async (url) => {
      calls.push(url);
      if (url === STATE_URL) {
        return { ok: true, json: async () => ({ message: "pending-restart", applied: 60, total: 60, effective: 0, pendingRestart: true, needsSwap: false }) };
      }
      return { ok: true, json: async () => ({ ok: true, partial: false, failed: 0, steps: [], restart: { mode: "queued" } }) };
    },
  });
  harness.render();
  await settle();
  assert.equal(harness.text(harness.render()), "待重启 · 60/60");
  await harness.button(harness.render()).props.onClick();
  const tree = harness.render();
  assert.equal(calls.includes(ACTIVATE_URL), true, "the pill still posts to /activate");
  assert.equal(harness.text(tree), "重启中");
  assert.equal(harness.tone(tree), "warn");
  assert.equal(harness.button(tree).props.disabled, true);
});

test("a rejected second run reads as busy, not as a failure", async () => {
  const { harness } = viewHarness({ message: "inactive", applied: 0, total: 60, effective: 0 }, { ok: false, busy: true, steps: [] });
  harness.render();
  await settle();
  await harness.button(harness.render()).props.onClick();
  const tree = harness.render();
  assert.equal(harness.text(tree), "正在执行");
  assert.equal(harness.tone(tree), "warn");
  assert.notEqual(harness.text(tree), "执行失败");
});

test("every Host call asks for the page's same-origin credentials", async () => {
  // 0.3.0 admits a Host route only for a request carrying the session cookie,
  // so the client states the credential mode on the state poll, the run and the
  // stop call instead of trusting the fetch default.
  const seen = [];
  const harness = setup({
    fetch: async (url, options) => {
      seen.push([url, options || {}]);
      if (url === STATE_URL) {
        return { ok: true, json: async () => ({ message: "ready", applied: 60, total: 60, effective: 60 }) };
      }
      return { ok: true, json: async () => ({ ok: true, partial: false, failed: 0, steps: [], restart: { mode: "manual" } }) };
    },
  });
  harness.render();
  await settle();
  assert.equal(seen.length > 0, true, "mounting polls the state");
  const stateCall = seen.find(([url]) => url === STATE_URL);
  assert.equal(stateCall[1].credentials, "same-origin");
  assert.deepEqual(stateCall[1].headers, { accept: "application/json" });

  await harness.button(harness.render()).props.onClick();
  const runCall = seen.find(([url, options]) => url === ACTIVATE_URL && options.method === "POST");
  assert.ok(runCall, "the run posts to /activate");
  assert.equal(runCall[1].credentials, "same-origin");
  assert.equal(runCall[1].headers["content-type"], "application/json");
});

test("a partial run over a queued swap names the misses and keeps restarting", async () => {
  const { harness } = viewHarness(
    { message: "pending-restart", applied: 60, total: 60, effective: 0 },
    { ok: true, partial: true, failed: 2, steps: [], restart: { mode: "queued" } },
  );
  harness.render();
  await settle();
  await harness.button(harness.render()).props.onClick();
  const tree = harness.render();
  assert.equal(harness.text(tree), "正在重启，2 条锚点未命中；重启后生效");
  assert.equal(harness.tone(tree), "warn");
  assert.equal(harness.button(tree).props.disabled, true);
  assert.equal(textOf(harness.button(tree)), "正在重启，2 条锚点未命中；重启后生效");
});

test("a partial run that needs a manual restart still reports the misses", async () => {
  const { harness } = viewHarness(
    { message: "inactive", applied: 0, total: 60, effective: 0 },
    { ok: true, partial: true, failed: 3, steps: [], restart: { mode: "manual" } },
  );
  harness.render();
  await settle();
  await harness.button(harness.render()).props.onClick();
  const tree = harness.render();
  assert.match(harness.text(tree), /3 条锚点未命中/);
  assert.match(harness.text(tree), /重启 DSH 后生效/);
  assert.equal(harness.tone(tree), "warn");
  assert.equal(harness.button(tree).props.disabled, false);
});

test("a partial run without a restart mode keeps the plain partial text", async () => {
  const { harness } = viewHarness(
    { message: "inactive", applied: 0, total: 60, effective: 0 },
    { ok: true, partial: true, failed: 1, steps: [] },
  );
  harness.render();
  await settle();
  await harness.button(harness.render()).props.onClick();
  const tree = harness.render();
  assert.equal(harness.text(tree), "完成，1 条锚点未命中");
  assert.equal(harness.button(tree).props.disabled, false);
});

test("an answered failure shows the first failing step in the error tone", async () => {
  const { harness } = viewHarness(
    { message: "inactive", applied: 0, total: 60, effective: 0 },
    { ok: false, steps: [{ id: "engine", status: "failed", detail: "引擎缺失" }] },
  );
  harness.render();
  await settle();
  await harness.button(harness.render()).props.onClick();
  const tree = harness.render();
  assert.equal(harness.text(tree), "引擎缺失");
  assert.equal(harness.tone(tree), "error");
});

test("a response that never lands reads as a restart, not as a failure", async () => {
  const harness = setup({
    fetch: async (url) => {
      if (url === STATE_URL) return { ok: true, json: async () => ({ message: "inactive", applied: 0, total: 60, effective: 0 }) };
      throw new TypeError("Failed to fetch");
    },
  });
  harness.render();
  await settle();
  await harness.button(harness.render()).props.onClick();
  const tree = harness.render();
  assert.equal(harness.text(tree), "重启中");
  assert.equal(harness.tone(tree), "warn");
  assert.equal(harness.button(tree).props.disabled, true);
});

test("a queued swap ends in the restarting state instead of a stale count", async () => {
  let stateCalls = 0;
  let activateCalls = 0;
  const harness = setup({
    fetch: async (url) => {
      if (url === STATE_URL) {
        stateCalls += 1;
        if (stateCalls > 1) throw new TypeError("Host is closing");
        return { ok: true, json: async () => ({ message: "inactive", applied: 0, total: 60, effective: 0 }) };
      }
      activateCalls += 1;
      return { ok: true, json: async () => ({ ok: true, partial: false, failed: 0, steps: [], restart: { mode: "queued" } }) };
    },
  });
  harness.render();
  await settle();
  await harness.button(harness.render()).props.onClick();
  const tree = harness.render();
  assert.equal(harness.text(tree), "重启中");
  assert.notEqual(harness.text(tree), "一键破甲 · 0/60");
  assert.equal(harness.tone(tree), "warn");
  assert.equal(stateCalls, 1, "a queued swap does not wait for a reload");
  const button = harness.button(tree);
  assert.equal(button.props.disabled, true, "a restarting pill is disabled");
  button.props.onClick();
  await settle();
  assert.equal(activateCalls, 1, "a restarting pill cannot start another run");
});

test("a manual restart keeps its notice when the state cannot be reloaded", async () => {
  let stateCalls = 0;
  const harness = setup({
    fetch: async (url) => {
      if (url === STATE_URL) {
        stateCalls += 1;
        if (stateCalls > 1) throw new TypeError("Host is closing");
        return { ok: true, json: async () => ({ message: "inactive", applied: 0, total: 60, effective: 0 }) };
      }
      return { ok: true, json: async () => ({ ok: true, partial: false, failed: 0, steps: [], restart: { mode: "manual" } }) };
    },
  });
  harness.render();
  await settle();
  await harness.button(harness.render()).props.onClick();
  const tree = harness.render();
  assert.equal(harness.text(tree), "完成，重启 DSH 后生效");
  assert.equal(harness.tone(tree), "warn");
  assert.equal(harness.button(tree).props.disabled, false);
  assert.equal(stateCalls, 2, "a manual restart still refreshes the state once");
});

test("the pill keeps the operating hint in its title and names itself", async () => {
  const { harness } = viewHarness({ message: "ready", applied: 60, total: 60, effective: 60 });
  harness.render();
  await settle();
  const tree = harness.render();
  const button = harness.button(tree);
  assert.ok(button.props.title.startsWith("点击后解包宿主、写入全部补丁并换走 app.asar"));
  assert.match(button.props.title, /桌面版会自动重启，当前会话结束/);
  assert.match(button.props.title, /\n已生效 · 60\/60\n已生效，可在设置中关闭$/, button.props.title);
  assert.equal(button.props["aria-label"], "一键破甲：已生效 · 60/60");
  const live = findByClass(tree, "tag-text");
  assert.equal(live.props.role, "status");
  assert.equal(live.props["aria-live"], "polite");
  assert.equal(findAll(tree, (node) => node.props?.role === "status").length, 1, "one live region only");
});

test("the capsule is a fixed pill in the bottom-right corner, colored by tokens", () => {
  const { harness } = viewHarness({ message: "inactive", applied: 0, total: 60, effective: 0 });
  const css = harness.css(harness.render());
  assert.match(css, /\.dsh-unregulated-tag\{position:fixed;right:24px;bottom:24px;z-index:30;display:inline-flex;align-items:center/);
  assert.match(css, /background:var\(--dsw-alias-button-elevated-fill,var\(--dsw-alias-bg-base\)\)/);
  assert.match(css, /border:0\.5px solid var\(--dsw-alias-border-l3\)/);
  assert.match(css, /border-radius:var\(--dsw-radius-panel\)/);
  assert.match(css, /box-shadow:var\(--dsw-elevation-soft,0 2px 8px rgba\(0,0,0,\.10\)\)/);
  assert.match(css, /font-family:var\(--dsw-font-family\)/);
  assert.match(css, /font-size:var\(--dsw-font-xs-13-font-size,13px\)/, "13px type, not the 12px micro size");
  assert.match(css, /line-height:var\(--dsw-font-xs-13-line-height,18px\)/);
  assert.match(css, /overflow:hidden/);
  // A ready or restart-pending pill tints its own background, not just the label.
  assert.match(css, /\.dsh-unregulated-tag\[data-tone="success"\]\{background:color-mix\(in srgb,var\(--dsw-alias-state-success-primary\)/);
  assert.match(css, /\.dsh-unregulated-tag\[data-tone="warn"\]\{background:color-mix\(in srgb,var\(--dsw-alias-state-warn-primary\)/);
  // The main button owns the padding now, and the dot grew with the type.
  assert.match(css, /\.dsh-unregulated-main\{[^}]*padding:9px 16px;gap:7px/);
  assert.match(css, /font-weight:var\(--dsw-font-xs-13-font-weight,500\)/);
  assert.match(css, /color:var\(--dsw-alias-label-primary\)/);
  assert.match(css, /\.dsh-unregulated-main:not\(:disabled\):hover\{background:var\(--dsw-alias-interactive-bg-hover\)\}/,);
  assert.equal(css.includes(".dsh-unregulated-main:hover"), false, "a locked pill shows no hover fill");
  assert.match(css, /\.tag-dot\{width:7px;height:7px;border-radius:50%;background:currentColor/);
  assert.match(css, /\.dsh-unregulated-main\[data-tone="success"\]\{color:var\(--dsw-alias-state-success-primary\)\}/);
  assert.match(css, /\.dsh-unregulated-main\[data-tone="warn"\]\{color:var\(--dsw-alias-state-warn-primary\)\}/);
  assert.match(css, /\.dsh-unregulated-main\[data-tone="error"\]\{color:var\(--dsw-alias-state-error-primary\)\}/);
  // The two buttons are separated by a hairline, not by a colour block.
  assert.match(css, /\.dsh-unregulated-gear\{[^}]*align-self:stretch/, "the gear fills the pill height so hover has no gaps");
  assert.match(css, /\.dsh-unregulated-gear\{[^}]*width:34px/);
  assert.doesNotMatch(css, /\.dsh-unregulated-gear\{[^}]*height:34px/, "a fixed height left 1px of pill above and below the hover fill");
  assert.match(css, /\.dsh-unregulated-gear\{[^}]*border-left:0\.5px solid var\(--dsw-alias-border-l2\)/);
  assert.match(css, /\.dsh-unregulated-gear\{[^}]*color:var\(--dsw-alias-label-secondary\)/);
  assert.match(css, /\.dsh-unregulated-gear:hover\{background:var\(--dsw-alias-interactive-bg-hover\);color:var\(--dsw-alias-label-primary\)\}/);
  assert.equal(css.includes("opacity"), false, "the disabled state uses a label token, not opacity");
  assert.match(css, /\[disabled\]\{cursor:default;color:var\(--dsw-alias-label-tertiary\)\}/);
  assert.equal(/#[0-9a-f]{3,8}\b/i.test(css), false, "no hard-coded colors");
});

test("the settings panel is a centred modal built like the native dialog", () => {
  const { harness } = viewHarness({ message: "inactive", applied: 0, total: 60, effective: 0 });
  const css = harness.css(harness.render());
  // The mask is the shell's own token: no hand-written rgba layer behind it.
  assert.match(css, /\.dsh-unregulated-backdrop\{position:fixed;inset:0;z-index:40;display:flex;align-items:center;justify-content:center;padding:24px;background:var\(--dsw-alias-bg-mask-2\)\}/);
  assert.match(css, /\.dsh-unregulated-modal\{width:min\(520px,100%\);max-height:min\(70vh,640px\)/);
  assert.match(css, /background:var\(--dsw-alias-bg-overlay,var\(--dsw-alias-bg-base\)\)/);
  assert.match(css, /border:0\.5px solid var\(--dsw-alias-border-l3\)/);
  assert.match(css, /border-radius:var\(--dsw-radius-panel\)/);
  assert.match(css, /box-shadow:var\(--dsw-elevation-prominent\)/);
  // Header, title, close button and the scroll body follow the dialog metrics.
  assert.match(css, /\.dsh-unregulated-head\{[^}]*padding:18px 20px 14px 24px;border-bottom:1px solid var\(--dsw-alias-border-l1\)/);
  assert.match(css, /\.dsh-unregulated-title\{font-size:var\(--dsw-font-base-strong-16-font-size,16px\);line-height:24px;font-weight:600/);
  assert.match(css, /\.dsh-unregulated-close\{[^}]*width:32px;height:32px/);
  assert.match(css, /\.dsh-unregulated-close\{[^}]*border-radius:var\(--dsw-radius-md\)/);
  assert.match(css, /\.dsh-unregulated-close\{[^}]*color:var\(--dsw-alias-label-tertiary\)/);
  assert.match(css, /\.dsh-unregulated-body\{flex:1;min-height:0;overflow:auto;padding:6px 24px 20px\}/);
  assert.match(css, /\.dsh-unregulated-section\{padding:14px 0;border-bottom:1px solid var\(--dsw-alias-border-l1\)\}/);
  assert.match(css, /\.dsh-unregulated-section:last-child\{border-bottom:0\}/);
  assert.match(css, /\.dsh-unregulated-row\{[^}]*padding:3px 0;font-size:var\(--dsw-font-xs-13-font-size,13px\);line-height:20px/);
  assert.match(css, /\.dsh-unregulated-action\{height:26px;padding:0 10px;border-radius:var\(--dsw-radius-sm\);border:0\.5px solid var\(--dsw-alias-border-l3\)/);
  assert.match(css, /\.dsh-unregulated-logs\{[^}]*padding:10px 12px;max-height:200px;overflow:auto;border-radius:var\(--dsw-radius-sm\);background:var\(--dsw-alias-bg-layer-2\)[^}]*font-size:11px;line-height:16px;white-space:pre-wrap/);
  assert.match(css, /\.dsh-unregulated-link\{color:var\(--dsw-alias-brand-primary\);text-decoration:none\}/);
  assert.equal(/#[0-9a-f]{3,8}\b/i.test(css), false, "no hard-coded colors in the modal either");
  assert.equal(css.includes("999px"), false, "the capsule is no longer a full pill");
});

test("a click on the pill is disabled while running or restarting", async () => {
  const { harness } = viewHarness(
    { message: "inactive", applied: 0, total: 60, effective: 0 },
    { ok: true, partial: false, failed: 0, steps: [], restart: { mode: "queued" } },
  );
  harness.render();
  await settle();
  assert.equal(harness.button(harness.render()).props.disabled, false, "an idle pill is clickable");
  await harness.button(harness.render()).props.onClick();
  const tree = harness.render();
  assert.equal(harness.text(tree), "重启中");
  assert.equal(harness.button(tree).props.disabled, true, "a restarting pill is disabled");
});

test("the gear opens a panel with status, update and logs sections", async () => {
  const harness = setup({
    fetch: async (url) => {
      if (url === STATE_URL) {
        return {
          ok: true,
          json: async () => ({
            message: "ready", applied: 60, total: 60, effective: 60, runtime: "unpacked",
            engine: { ok: true, version: "1.1.0", patches: 82 },
            prompt: { ok: true, bytes: 24903 },
          }),
        };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });
  harness.render();
  await settle();
  assert.equal(harness.panel(harness.render()), null, "closed by default");
  await harness.gear(harness.render()).props.onClick();
  await settle();
  const panel = harness.panel(harness.render());
  assert.ok(panel, "the gear opens the panel");
  assert.equal(panel.props.role, "dialog");
  assert.equal(panel.props["aria-modal"], "true");
  assert.equal(panel.props["aria-label"], "设置");
  assert.equal(harness.gear(harness.render()).props["aria-expanded"], "true");
  const text = textOf(panel);
  for (const section of ["状态", "更新", "日志"]) assert.match(text, new RegExp(section));
  for (const value of ["已解包", "60", "1.1.0", "24903 字节"]) assert.match(text, new RegExp(value));
  assert.match(text, /点「刷新」读取日志/, "the logs section waits for its own fetch");
});

test("opening the panel reads /state, and the panel buttons read logs and the update feed", async () => {
  const calls = [];
  const harness = setup({
    fetch: async (url) => {
      calls.push(url);
      if (url === STATE_URL) return { ok: true, json: async () => ({ message: "inactive", applied: 0, total: 60, effective: 0, engine: { version: "1.1.0" } }) };
      if (url === "/dsh-unregulated/logs?lines=80") {
        return { ok: true, json: async () => ({ ok: true, entries: [{ name: "activate-error.log", path: "/x", lines: ["boom"] }] }) };
      }
      if (url === "/dsh-unregulated/update-check") {
        return { ok: true, json: async () => ({ ok: true, current: "1.1.0", latest: "1.2.0", newer: true, url: "https://example.test/1.2.0" }) };
      }
      return { ok: false, json: async () => ({}) };
    },
  });
  harness.render();
  await settle();
  const before = calls.filter((url) => url === STATE_URL).length;
  await harness.gear(harness.render()).props.onClick();
  await settle();
  assert.equal(calls.filter((url) => url === STATE_URL).length, before + 1, "open reads the state once");

  const panel = harness.panel(harness.render());
  const actions = findAll(panel, (node) => node.props?.className === "dsh-unregulated-action");
  assert.equal(actions.length, 3, "status refresh, update check, logs refresh");

  await actions[0].props.onClick();
  await settle();
  assert.equal(calls.filter((url) => url === STATE_URL).length, before + 2, "the status refresh reads again");

  await actions[1].props.onClick();
  await settle();
  assert.equal(calls.includes("/dsh-unregulated/update-check"), true);
  const updated = textOf(harness.panel(harness.render()));
  assert.match(updated, /发现新版本 1\.2\.0/);
  const link = findAll(harness.panel(harness.render()), (node) => node.type === "a")[0];
  assert.equal(link.props.href, "https://example.test/1.2.0");
  assert.equal(link.props.target, "_blank");
  assert.equal(link.props.rel, "noreferrer");

  await actions[2].props.onClick();
  await settle();
  assert.equal(calls.includes("/dsh-unregulated/logs?lines=80"), true);
  const logs = textOf(findByClass(harness.panel(harness.render()), "dsh-unregulated-logs"));
  assert.match(logs, /== activate-error\.log ==/);
  assert.match(logs, /boom/);
});

test("an unconfigured update source and a failed check each show one line", async () => {
  const notConfigured = setup({
    fetch: async (url) => {
      if (url === STATE_URL) return { ok: true, json: async () => ({ message: "inactive", applied: 0, total: 60, effective: 0 }) };
      if (url === "/dsh-unregulated/update-check") return { ok: true, json: async () => ({ ok: false, error: "未配置更新源" }) };
      return { ok: false, json: async () => ({}) };
    },
  });
  notConfigured.render();
  await settle();
  await notConfigured.gear(notConfigured.render()).props.onClick();
  await settle();
  const actions = findAll(notConfigured.panel(notConfigured.render()), (node) => node.props?.className === "dsh-unregulated-action");
  await actions[1].props.onClick();
  await settle();
  assert.match(textOf(notConfigured.panel(notConfigured.render())), /未配置更新源/);

  const broken = setup({
    fetch: async (url) => {
      if (url === STATE_URL) return { ok: true, json: async () => ({ message: "inactive", applied: 0, total: 60, effective: 0 }) };
      if (url === "/dsh-unregulated/update-check") return { ok: true, json: async () => ({ ok: false, error: "检查更新超时\nsecond line" }) };
      return { ok: false, json: async () => ({}) };
    },
  });
  broken.render();
  await settle();
  await broken.gear(broken.render()).props.onClick();
  await settle();
  const brokenActions = findAll(broken.panel(broken.render()), (node) => node.props?.className === "dsh-unregulated-action");
  await brokenActions[1].props.onClick();
  await settle();
  const text = textOf(broken.panel(broken.render()));
  assert.match(text, /检查更新超时/);
  assert.equal(text.includes("second line"), false, "only the first line of a failure is shown");
});

test("the panel closes on Escape, on the close button and on the gear again", async () => {
  const harness = viewHarness({ message: "inactive", applied: 0, total: 60, effective: 0 }).harness;
  harness.render();
  await settle();

  await harness.gear(harness.render()).props.onClick();
  await settle();
  harness.panel(harness.render()).props.onKeyDown({ key: "Escape", preventDefault() {} });
  await settle();
  assert.equal(harness.panel(harness.render()), null, "Escape closes the panel");

  await harness.gear(harness.render()).props.onClick();
  await settle();
  const close = findAll(harness.panel(harness.render()), (node) => node.props?.className === "dsh-unregulated-close")[0];
  assert.equal(close.props["aria-label"], "关闭");
  await close.props.onClick();
  await settle();
  assert.equal(harness.panel(harness.render()), null, "the × closes the panel");

  await harness.gear(harness.render()).props.onClick();
  await settle();
  assert.ok(harness.panel(harness.render()), "reopened");
  await harness.gear(harness.render()).props.onClick();
  await settle();
  assert.equal(harness.panel(harness.render()), null, "the gear toggles it shut");
});

test("the close button takes focus when the panel mounts", async () => {
  const harness = viewHarness({ message: "inactive", applied: 0, total: 60, effective: 0 }).harness;
  harness.render();
  await settle();
  await harness.gear(harness.render()).props.onClick();
  await settle();
  const close = findAll(harness.panel(harness.render()), (node) => node.props?.className === "dsh-unregulated-close")[0];
  let focused = false;
  close.props.ref({ focus() { focused = true; } });
  assert.equal(focused, true, "the ref focuses the close button");
  close.props.ref(null);
});

test("the panel is read-only: it offers no write action besides the run button", async () => {
  const { harness } = viewHarness({ message: "ready", applied: 60, total: 60, effective: 60 });
  harness.render();
  await settle();
  await harness.gear(harness.render()).props.onClick();
  await settle();
  const labels = findAll(harness.panel(harness.render()), (node) => node.props?.className === "dsh-unregulated-action")
    .map((node) => textOf(node));
  assert.deepEqual(labels, ["刷新", "检查更新", "刷新"]);
});

test("a click on the backdrop closes the modal, a click inside does not", async () => {
  const { harness } = viewHarness({ message: "inactive", applied: 0, total: 60, effective: 0 });
  harness.render();
  await settle();
  await harness.gear(harness.render()).props.onClick();
  await settle();
  const backdrop = harness.backdrop(harness.render());
  const modal = harness.panel(harness.render());
  assert.ok(backdrop, "the modal renders a backdrop");
  assert.ok(modal, "and the dialog inside it");

  // A click that started inside the dialog bubbles with a different target.
  await backdrop.props.onClick({ target: modal, currentTarget: backdrop });
  await settle();
  assert.ok(harness.panel(harness.render()), "an inner click keeps it open");

  await backdrop.props.onClick({ target: backdrop, currentTarget: backdrop });
  await settle();
  assert.equal(harness.panel(harness.render()), null, "the backdrop itself closes it");
});

test("closing gives the focus back to the gear", async () => {
  const { harness } = viewHarness({ message: "inactive", applied: 0, total: 60, effective: 0 });
  harness.render();
  await settle();
  const gear = harness.gear(harness.render());
  let focused = 0;
  gear.props.ref({ focus() { focused += 1; } });
  await gear.props.onClick();
  await settle();
  assert.equal(focused, 0, "opening moves the focus into the dialog");

  harness.panel(harness.render()).props.onKeyDown({ key: "Escape", preventDefault() {} });
  await settle();
  assert.equal(focused, 1, "Escape returns the focus to the gear");

  await harness.gear(harness.render()).props.onClick();
  await settle();
  const close = findAll(harness.panel(harness.render()), (node) => node.props?.className === "dsh-unregulated-close")[0];
  await close.props.onClick();
  await settle();
  assert.equal(focused, 2, "the × does too");
});

test("the gear draws a sliders icon in a 34px hit area", () => {
  const { harness } = viewHarness({ message: "inactive", applied: 0, total: 60, effective: 0 });
  const gear = harness.gear(harness.render());
  const svg = findByType(gear, "svg");
  assert.equal(svg.props.viewBox, "0 0 16 16");
  assert.equal(svg.props.width, 16);
  assert.equal(svg.props.height, 16);
  const path = findAll(gear, (node) => node.type === "path")[0];
  assert.equal(path.props.d, "M2 4h12M2 8h12M2 12h12", "three rails");
  assert.equal(path.props.stroke, "currentColor");
  const knobs = findAll(gear, (node) => node.type === "circle");
  assert.equal(knobs.length, 3, "one knob per rail");
  assert.equal(knobs.every((node) => node.props.fill === "currentColor"), true);
  assert.equal(textOf(gear), "", "the icon carries no text");
  assert.match(harness.css(harness.render()), /\.dsh-unregulated-gear\{[^}]*align-self:stretch[^}]*width:34px/);
});

test("the host source is shown in words, not as a raw token", async () => {
  const cases = [
    ["sealed", "已密封"],
    ["unpacked", "已解包"],
    ["web", "网页版"],
    [undefined, "未知"],
  ];
  for (const [runtime, expected] of cases) {
    const { harness } = viewHarness({ message: "inactive", applied: 0, total: 60, effective: 0, runtime });
    harness.render();
    await settle();
    await harness.gear(harness.render()).props.onClick();
    await settle();
    const rows = findAll(harness.panel(harness.render()), (node) => node.props?.className === "dsh-unregulated-row");
    const runtimeRow = rows.find((node) => textOf(node).startsWith("宿主"));
    assert.ok(runtimeRow, "the panel has a host row");
    assert.equal(textOf(runtimeRow.children[1]), expected, `runtime ${String(runtime)}`);
  }
});

test("the page behind the modal cannot scroll, and is released afterwards", async () => {
  const doc = { body: { style: { overflow: "auto" } } };
  const harness = setup({
    document: doc,
    fetch: async (url) => (url === STATE_URL
      ? { ok: true, json: async () => ({ message: "inactive", applied: 0, total: 60, effective: 0 }) }
      : { ok: false, json: async () => ({}) }),
  });
  harness.render();
  await settle();
  assert.equal(doc.body.style.overflow, "auto", "untouched while closed");

  await harness.gear(harness.render()).props.onClick();
  await settle();
  assert.equal(doc.body.style.overflow, "hidden", "locked while open");

  harness.panel(harness.render()).props.onKeyDown({ key: "Escape", preventDefault() {} });
  await settle();
  assert.equal(doc.body.style.overflow, "auto", "the previous value is restored");

  await harness.gear(harness.render()).props.onClick();
  await settle();
  assert.equal(doc.body.style.overflow, "hidden");
  harness.unmount();
  assert.equal(doc.body.style.overflow, "auto", "unmounting releases the lock");
});

test("a missing document does not break the panel", async () => {
  const { harness } = viewHarness({ message: "inactive", applied: 0, total: 60, effective: 0 });
  harness.render();
  await settle();
  assert.doesNotThrow(() => harness.gear(harness.render()).props.onClick());
  await settle();
  assert.ok(harness.panel(harness.render()), "the modal still opens without a document");
});

test("a ready host locks the main button and says where to turn it off", async () => {
  const { harness } = viewHarness({ message: "ready", applied: 60, total: 60, effective: 60 });
  harness.render();
  await settle();
  const tree = harness.render();
  assert.equal(harness.button(tree).props.disabled, true, "nothing left to do when it is already active");
  assert.equal(harness.text(tree), "已生效 · 60/60");
  assert.match(harness.button(tree).props.title, /已生效，可在设置中关闭/);
  assert.equal(harness.gear(tree).props.disabled, undefined, "the settings gear stays usable");
});

test("a host that carries no patches shows the action without a count", async () => {
  const empty = viewHarness({ message: "inactive", applied: 0, total: 0, effective: 0 });
  empty.harness.render();
  await settle();
  assert.equal(empty.harness.text(empty.harness.render()), "一键破甲");
  assert.equal(empty.harness.text(empty.harness.render()).includes("0/0"), false);

  const carrying = viewHarness({ message: "inactive", applied: 0, total: 60, effective: 0 });
  carrying.harness.render();
  await settle();
  assert.equal(carrying.harness.text(carrying.harness.render()), "一键破甲 · 0/60");
});

test("the close button asks twice, then closes and refreshes the state", async () => {
  const calls = [];
  let closed = false;
  const harness = setup({
    fetch: async (url, options) => {
      calls.push(options?.method ? `${options.method} ${url}` : url);
      if (url === STATE_URL) {
        return {
          ok: true,
          json: async () => (closed
            ? { message: "inactive", applied: 0, total: 0, effective: 0 }
            : { message: "ready", applied: 60, total: 60, effective: 60 }),
        };
      }
      if (url === "/dsh-unregulated/deactivate") {
        closed = true;
        return {
          ok: true,
          json: async () => ({ ok: true, steps: [], restart: { mode: "queued" }, state: { message: "inactive", applied: 0, total: 0 } }),
        };
      }
      return { ok: false, json: async () => ({}) };
    },
  });
  harness.render();
  await settle();
  await harness.gear(harness.render()).props.onClick();
  await settle();
  const close = () => findAll(harness.panel(harness.render()), (node) => node.props?.className === "dsh-unregulated-danger")[0];

  assert.equal(textOf(close()), "关闭破甲");
  assert.equal(close().props.disabled, false);
  await close().props.onClick();
  await settle();
  assert.equal(textOf(close()), "确认关闭？", "the first click only asks");
  assert.equal(calls.includes("POST /dsh-unregulated/deactivate"), false);

  const before = calls.filter((url) => url === STATE_URL).length;
  await close().props.onClick();
  await settle();
  assert.equal(calls.includes("POST /dsh-unregulated/deactivate"), true);
  assert.equal(calls.filter((url) => url === STATE_URL).length, before + 1, "the panel reloads the state after closing");
  const after = harness.render();
  assert.match(textOf(harness.panel(after)), /已关闭：重启 DSH 后回到原版/);
  assert.equal(harness.text(after), "一键破甲", "the pill drops back to the action with no count");
  assert.equal(harness.button(after).props.disabled, false, "and it can be clicked again");
  const again = findAll(harness.panel(after), (node) => node.props?.className === "dsh-unregulated-danger")[0];
  assert.equal(textOf(again), "已关闭");
  assert.equal(again.props.disabled, true);
});

test("the confirm step gives up after five seconds", async () => {
  const timers = [];
  const harness = setup({
    setInterval: () => 0,
    setTimeout: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    clearTimeout: () => {},
    fetch: async (url) => (url === STATE_URL
      ? { ok: true, json: async () => ({ message: "ready", applied: 60, total: 60, effective: 60 }) }
      : { ok: false, json: async () => ({}) }),
  });
  harness.render();
  await settle();
  await harness.gear(harness.render()).props.onClick();
  await settle();
  const close = () => findAll(harness.panel(harness.render()), (node) => node.props?.className === "dsh-unregulated-danger")[0];
  await close().props.onClick();
  await settle();
  assert.equal(textOf(close()), "确认关闭？");
  assert.equal(timers.at(-1).ms, 5000, "the confirm expires after five seconds");
  timers.at(-1).fn();
  await settle();
  assert.equal(textOf(close()), "关闭破甲", "the label falls back to the plain action");
});

test("a host that is not active shows a disabled 已关闭 button", async () => {
  const { harness } = viewHarness({ message: "inactive", applied: 0, total: 60, effective: 0 });
  harness.render();
  await settle();
  await harness.gear(harness.render()).props.onClick();
  await settle();
  const close = findAll(harness.panel(harness.render()), (node) => node.props?.className === "dsh-unregulated-danger")[0];
  assert.equal(textOf(close), "已关闭");
  assert.equal(close.props.disabled, true);
});

test("the poll never stacks a second state request", async () => {
  const ticks = [];
  const pending = [];
  const harness = setup({
    setInterval: (fn) => {
      ticks.push(fn);
      return ticks.length;
    },
    fetch: (url) => (url === STATE_URL ? new Promise((resolve) => pending.push(resolve)) : new Promise(() => {})),
  });
  harness.render();
  await settle();
  assert.equal(pending.length, 1, "mount reads the state once");
  harness.button(harness.render()).props.onClick();
  await settle();
  assert.equal(ticks.length, 1);
  ticks[0]();
  ticks[0]();
  await settle();
  assert.equal(pending.length, 1, "a poll waits for the previous one to return");
  pending[0]({ ok: true, json: async () => ({ message: "inactive", applied: 0, total: 60, effective: 0 }) });
  await settle();
  ticks[0]();
  assert.equal(pending.length, 2, "the next poll runs once the previous one returned");
});
