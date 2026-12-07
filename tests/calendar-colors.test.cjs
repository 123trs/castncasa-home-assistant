const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const component = path.join(__dirname, "../custom_components/castncasa");
const frontend = path.join(component, "frontend");
const source = fs.readFileSync(path.join(frontend, "castncasa-time-calendar.js"), "utf8");
const patch = fs.readFileSync(path.join(frontend, "castncasa-calendar-patch.js"), "utf8");
const A = "calendar.castncasa_resident_a_abwesenheit_monat";
const B = "calendar.castncasa_resident_b_abwesenheit_monat";
const HOLIDAY = "calendar.castncasa_feiertage";
const GREEN = "#23733e", PETROL = "#0B7285", GREY = "#607d8b", ORANGE = "#E76F51";
const day = new Date(2026, 11, 7);

function element() {
  const children = [];
  return {
    children, dataset: {}, className: "", textContent: "",
    style: { setProperty(key, value) { this[key] = value; } },
    classList: { add() {} },
    appendChild(child) { children.push(child); return child; },
    querySelector() { return null; },
    querySelectorAll(selector) {
      return children.filter(child => selector === "*" || selector === "." + child.className);
    },
    remove() {},
  };
}
function shift(id, title, extra = {}) {
  return { title, start: day, backgroundColor: GREY, borderColor: GREY,
    extendedProps: { calendar: id, ...extra } };
}
async function fixture(mobile) {
  const elements = new Map();
  const context = vm.createContext({
    Date, HTMLElement: class {},
    customElements: {
      get: key => elements.get(key),
      define: (key, value) => elements.set(key, value),
      whenDefined: () => Promise.resolve(),
    },
    document: { createElement: element },
    window: {
      matchMedia: query => ({ matches: mobile ? query.includes("max-width") : query.includes("min-width") }),
      requestAnimationFrame: fn => fn(),
      setInterval: () => 1,
      clearInterval() {},
    },
  });
  vm.runInContext(source, context);
  const Card = elements.get("castncasa-time-calendar");
  // Exercise the real responsive patch without running the unrelated FullCalendar
  // initialization or browser scheduling machinery.
  Card.prototype._tuneCalendar = function() {};
  vm.runInContext(patch, context);
  await Promise.resolve();
  const card = new Card();
  card.config = {};
  card._residentInfo = [{ id: A, name: "Resident A" }, { id: B, name: "Resident B" }];
  card._hass = { states: {
    [A]: { attributes: { resident_color: GREEN } },
    [B]: { attributes: { resident_color: PETROL } },
  }};
  return card;
}

test("backend colors win over grey Home Assistant event defaults and local overrides", async () => {
  const card = await fixture(false);
  card.config.resident_colors = { [A]: "#112233" };
  assert.equal(card._residentColor(A, shift(A, "F1")), GREEN);
  assert.equal(card._residentColor(B, shift(B, "T1")), PETROL);
  card._hass.states[A].attributes.resident_color = "invalid";
  assert.equal(card._residentColor(A, shift(A, "F1")), "#112233");
  card.config.resident_colors = {};
  assert.equal(card._residentColor(A, shift(A, "F1")), card._fallbackColor("Resident A"));
  assert.equal(card._residentColor(HOLIDAY, { backgroundColor: ORANGE }), ORANGE);
});

test("desktop shift segments, overnight carry and legend share resident colors", async () => {
  const card = await fixture(false);
  const normal = element(), night = element(), carry = element();
  card._styleMonthEvent({ el: normal, event: shift(A, "F1 06:00–13:30") });
  card._styleMonthEvent({ el: night, event: shift(B, "N1 21:00–06:00") });
  card._styleMonthEvent({ el: carry, event: shift(B, "N1 21:00–06:00", { castncasaCarry: true }) });
  assert.equal(normal.children[0].style.background, GREEN);
  assert.equal(night.children[0].style.background, PETROL);
  assert.equal(carry.children[0].style.background, PETROL);
  assert.equal(normal.dataset.castncasaResident, A);
  const chips = [element(), element()];
  const blocks = [A, B].map((id, i) => ({
    dataset: { entity: id },
    querySelector: selector => selector === ".castncasa-resident-chip" ? chips[i] : null,
  }));
  card.querySelectorAll = () => blocks;
  card._updateLegend({ getEvents: () => [], getDate: () => day }, new Map([[A, GREY], [B, GREY]]));
  assert.deepEqual(chips.map(chip => chip.style.background), [GREEN, PETROL]);
});

test("mobile renders both residents in their actual colors even when every event is grey", async () => {
  const card = await fixture(true);
  const events = [shift(B, "T1 05:45–15:15"), shift(A, "F1 06:00–13:30"),
    { ...shift(HOLIDAY, "Holiday"), backgroundColor: ORANGE }];
  const target = element(), dayCell = element(), full = element();
  full.calendar = { getEvents: () => events, getDate: () => day };
  card._card = {};
  card._findDeep = (root, selector) => {
    if (selector === "ha-full-calendar") return full;
    if (selector === '[data-date="2026-12-07"]') return dayCell;
    if (selector === ".fc-daygrid-day-events") return target;
    return null;
  };
  card._tuneCalendar();
  assert.equal(target.children.length, 1);
  assert.deepEqual(target.children[0].children.map(chip => [chip.textContent, chip.style.background]),
    [["F1", GREEN], ["T1", PETROL]]);
});

test("desktop repaint follows color changes without changing event data", async () => {
  const card = await fixture(false);
  const segment = element(); segment.className = "castncasa-timebar-segment";
  segment.style.background = GREY;
  const event = element(); event.dataset.castncasaResident = A; event.appendChild(segment);
  const full = element(); full.calendar = {};
  full.querySelectorAll = selector => selector === "[data-castncasa-resident]" ? [event] : [];
  card._card = {};
  card._findDeep = () => full;
  card._tuneCalendar();
  assert.equal(segment.style.background, GREEN);
  card._hass.states[A].attributes.resident_color = "#884422";
  card._tuneCalendar();
  assert.equal(segment.style.background, "#884422");
});

test("both backend calendar entities expose resident_color and frontend cache is versioned", () => {
  const backend = fs.readFileSync(path.join(component, "calendar.py"), "utf8");
  assert.equal((backend.match(/"resident_color": self\.initial_color/g) || []).length, 2);
  const manifest = JSON.parse(fs.readFileSync(path.join(component, "manifest.json"), "utf8"));
  const constants = fs.readFileSync(path.join(component, "const.py"), "utf8");
  assert.ok(constants.includes('INTEGRATION_VERSION = "' + manifest.version + '"'));
  const init = fs.readFileSync(path.join(component, "__init__.py"), "utf8");
  assert.ok(init.includes('castncasa-time-calendar.js?v={INTEGRATION_VERSION}'));
  assert.ok(init.includes('castncasa-calendar-patch.js?v={INTEGRATION_VERSION}'));
});
