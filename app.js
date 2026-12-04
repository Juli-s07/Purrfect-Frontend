const API_URL = "http://127.0.0.1:8000/api";
const AUTH_URL = "http://127.0.0.1:8000/auth"; // auth підключено поза /api
// У urls.py адреси зі слешем (cats/), тому тут "/"
const SLASH = "/";

const AUTH_PATHS = {
  register: "/register/",
  login: "/login/",
  refresh: "/login/refresh/",
  logout: "/logout/",
  verify: "/verify-email/",
  resend: "/resend-code/",
};

const STATUS_LABELS = {
  available: "Available",
  reserved: "Reserved",
  sold: "Sold",
  not_for_sale: "Not for sale",
};

const $ = (id) => document.getElementById(id);

function escapeHtml(value) {
  const div = document.createElement("div");
  div.textContent = value ?? "";
  return div.innerHTML;
}

// Значення для атрибутів (HTML не екранує лапки всередині текстового вузла)
function escapeAttr(value) {
  return escapeHtml(value).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// ISO 3166-1 alpha-2: коди для списку країн у формах (бекенд приймає саме код)
const COUNTRY_CODES = (
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ " +
  "CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR " +
  "GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP " +
  "KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT " +
  "MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW " +
  "SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG " +
  "UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW"
).split(" ");

const regionNames = (() => {
  try {
    return new Intl.DisplayNames(["en"], {
      type: "region"
    });
  } catch (e) {
    return null;
  }
})();

function countryLabel(code) {
  try {
    return (regionNames && regionNames.of(code)) || code;
  } catch (e) {
    return code;
  }
}

// Country comes from the API as {code: "UA", name: "Ukraine"} (breeders)
// or as a plain code "UA" (applications)
function countryName(item) {
  const c = item && item.country_code;
}

function priceHtml(cat) {
  return cat.price == null ? "" : `<p class="price">${cat.price} UAH</p>`;
}

// Country comes from the API as {code: "UA", name: "Ukraine"}
function countryName(breeder) {
  const c = breeder && breeder.country_code;
  if (!c) return "";
  return typeof c === "string" ? countryLabel(c) : c.name || c.code || "";
}

// ---------- Токени ----------

const ACCESS_KEY = "access_token";
const REFRESH_KEY = "refresh_token";
const USERNAME_KEY = "username";

const tokens = {
  get access() {
    return localStorage.getItem(ACCESS_KEY);
  },
  get refresh() {
    return localStorage.getItem(REFRESH_KEY);
  },
  set(access, refresh) {
    if (access) localStorage.setItem(ACCESS_KEY, access);
    if (refresh) localStorage.setItem(REFRESH_KEY, refresh);
  },
  clear() {
    localStorage.removeItem(ACCESS_KEY);
    localStorage.removeItem(REFRESH_KEY);
    localStorage.removeItem(USERNAME_KEY);
  },
};

// Дізнаємося, коли спливає токен (поле exp у JWT, у секундах)
function tokenExpiresInSeconds(token) {
  try {
    const payload = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    return payload.exp - Date.now() / 1000;
  } catch (e) {
    return Infinity; // не вдалося прочитати — нехай вирішить сервер
  }
}

// ---------- HTTP ----------

class ApiError extends Error {
  constructor(message, status, data) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

function messageFromBody(body, status) {
  if (body && typeof body === "object") {
    if (body.message) return body.message;
    if (body.detail) return body.detail;
  }
  return `Error ${status}`;
}

let refreshPromise = null;

// Оновлює access-токен за допомогою refresh-токена.
// Якщо оновлення вже триває — всі запити чекають на один і той самий результат.
function refreshAccess() {
  if (refreshPromise) return refreshPromise;

  refreshPromise = (async () => {
    const refresh = tokens.refresh;
    if (!refresh) throw new ApiError("Session expired", 401);

    const response = await fetch(`${AUTH_URL}${AUTH_PATHS.refresh}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        refresh
      }),
    });
    if (!response.ok) {
      clearSession(); // refresh недійсний або прострочений — потрібен новий логін
      throw new ApiError("Session expired. Please log in again.", 401);
    }
    const data = await response.json();
    tokens.set(data.access, data.refresh); // refresh прийде, лише якщо на бекенді ротація
    return data.access;
  })().finally(() => {
    refreshPromise = null;
  });

  return refreshPromise;
}

async function request(path, {
  method = "GET",
  body,
  auth = true,
  base = API_URL
} = {}) {
  // Заздалегідь оновлюємо access, якщо він спливає менш ніж за 30 с
  if (auth && tokens.access && tokens.refresh && tokenExpiresInSeconds(tokens.access) < 30) {
    try {
      await refreshAccess();
    } catch (e) {
      /* continue without a token */
    }
  }

  async function send() {
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (auth && tokens.access) headers["Authorization"] = `Bearer ${tokens.access}`;
    return fetch(`${base}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  }

  let response = await send();

  // Сервер каже, що access недійсний — оновлюємо і повторюємо запит один раз
  if (response.status === 401 && auth && tokens.refresh) {
    await refreshAccess();
    response = await send();
  }

  let data = null;
  try {
    data = await response.json();
  } catch (e) {}

  if (!response.ok) {
    throw new ApiError(messageFromBody(data, response.status), response.status, data);
  }
  return data;
}

const api = (path) => request(path);

// ---------- Користувач / права / кеш котів ----------
let meCache = null;
let mePromise = null;
let allCatsCache = null;
let breedsCache = null;
let breedersForFormCache = null;
let currentBreederData = null; // для адмін-редагування
let breederEditTargetId = null; // null = власний профіль, id = адмін редагує чужого
const breederPedigreesCache = new Map();
let currentCatId = null;
let currentBreederId = null;
let catHistory = [];
let catDialogOriginBreederId = null;
let catsPage = 1;

// ---------- Улюблені (favourites) ----------
let favIds = new Set(); // id котів, яких лайкнув поточний користувач
let favSynced = false; // чи вже завантажено список улюблених для цієї сесії
const favBusy = new Set(); // коти, для яких зараз іде запит (захист від подвійних кліків)
let favouritesRequest = 0;

const FAV_EMPTY_TEXT = "You haven't liked any cats yet. Tap the heart on a cat card to save it here.";

// Кнопка-серце. Видима лише авторизованим (див. body.is-auth у CSS).
function favButtonHtml(id, withText = false) {
  const on = favIds.has(Number(id));
  const label = on ? "Remove from favourites" : "Add to favourites";
  return `<button type="button" class="fav-btn${withText ? " fav-btn-lg" : ""}${on ? " active" : ""}" data-fav-id="${id}" aria-pressed="${on}" aria-label="${label}" title="${label}">
    <svg class="fav-icon" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>${withText ? `<span class="fav-text">${on ? "In favourites" : "Add to favourites"}</span>` : ""}
  </button>`;
}

// Синхронізує вигляд усіх сердець на сторінці зі станом favIds
function refreshFavButtons() {
  document.querySelectorAll(".fav-btn").forEach((btn) => {
    const on = favIds.has(Number(btn.dataset.favId));
    const label = on ? "Remove from favourites" : "Add to favourites";
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-pressed", String(on));
    btn.setAttribute("aria-label", label);
    btn.title = label;
    const text = btn.querySelector(".fav-text");
    if (text) text.textContent = on ? "In favourites" : "Add to favourites";
  });
}

let toastTimer = null;

function showToast(text, sourceEl) {
  let el = $("toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "toast";
    el.className = "toast";
    el.setAttribute("role", "status");
  }
  // Модальні вікна лежать у «top layer», тому тост кладемо всередину того,
  // в якому клікнули серце (або в body, якщо клік був на сторінці)
  const host = sourceEl?.closest("dialog") || document.body;
  if (el.parentElement !== host) host.appendChild(el);
  el.textContent = text;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 3500);
}

// Викликається з renderAuth: показує/ховає елементи для авторизованих
// і один раз за сесію підтягує список улюблених.
async function syncFavourites() {
  const loggedIn = Boolean(tokens.access);
  document.body.classList.toggle("is-auth", loggedIn);
  $("favourites-tab").hidden = !loggedIn;
  if (!loggedIn) {
    favIds = new Set();
    favSynced = false;
    refreshFavButtons();
    return;
  }
  if (favSynced) return;
  try {
    const cats = await api(`/favorites${SLASH}`);
    if (!tokens.access) return; // вийшли, поки йшов запит
    favIds = new Set(cats.map((c) => c.id));
    favSynced = true;
    refreshFavButtons();
  } catch (err) {
    // не критично: серця просто залишаться порожніми
  }
}

async function toggleFavourite(rawId, sourceEl) {
  const id = Number(rawId);
  if (!tokens.access) {
    showToast("To like a cat, please register or log in.", sourceEl);
    return;
  }
  if (favBusy.has(id)) return;
  const wasFav = favIds.has(id);
  if (wasFav) favIds.delete(id);
  else favIds.add(id);
  refreshFavButtons();
  try {
    await request(`/cats/${id}/favorite${SLASH}`, {
      method: wasFav ? "DELETE" : "PUT"
    });
    // Якщо прибрали з улюблених на самій сторінці «Favourites» — прибираємо картку
    if (wasFav && !$("view-favourites").hidden) {
      $("favourites-list").querySelector(`[data-id="${id}"]`)?.remove();
      if (!$("favourites-list").children.length) $("favourites-message").textContent = FAV_EMPTY_TEXT;
    }
  } catch (err) {
    if (tokens.access) {
      if (wasFav) favIds.add(id);
      else favIds.delete(id);
      refreshFavButtons();
      showToast(`Could not update favourites: ${formatErrors(err)}`);
    }
  } finally {
    favBusy.delete(id);
  }
}

function favCardHtml(cat) {
  return `
    <article class="card" data-id="${cat.id}" tabindex="0">
      ${favButtonHtml(cat.id)}
      <img src="${escapeHtml(cat.photo_url)}" alt="${escapeHtml(cat.name)}">
      <h3>${escapeHtml(cat.name)}</h3>
      ${cat.breed ? `<p>${escapeHtml(cat.breed.name)}</p>` : ""}
      <p>Sex: ${cat.sex === "female" ? "Female" : "Male"}</p>
      ${priceHtml(cat)}
      <p class="status ${cat.status}">${STATUS_LABELS[cat.status] ?? cat.status}</p>
    </article>`;
}

async function loadFavourites() {
  const req = ++favouritesRequest;
  const message = $("favourites-message");
  const list = $("favourites-list");
  message.textContent = "Loading...";
  list.replaceChildren();
  try {
    const cats = await api(`/favorites${SLASH}`);
    if (req !== favouritesRequest || !tokens.access) return;
    favIds = new Set(cats.map((c) => c.id));
    favSynced = true;
    message.textContent = cats.length ? "" : FAV_EMPTY_TEXT;
    list.innerHTML = cats.map(favCardHtml).join("");
    refreshFavButtons();
  } catch (err) {
    if (req !== favouritesRequest) return;
    message.textContent = `Could not load favourites: ${formatErrors(err)}`;
  }
}

async function loadMe() {
  if (!tokens.access) {
    meCache = null;
    return null;
  }
  if (meCache) return meCache;
  if (mePromise) return mePromise;
  const pending = request("/users/me/", {
      base: AUTH_URL
    })
    .then((data) => {
      if (mePromise !== pending) return meCache;
      meCache = data;
      return data;
    })
    .catch(() => null)
    .finally(() => {
      if (mePromise === pending) mePromise = null;
    });
  mePromise = pending;
  return pending;
}

async function loadAllCats() {
  if (allCatsCache) return allCatsCache;
  const limit = 100;
  let page = 1;
  let total = Infinity;
  const items = [];
  while (items.length < total) {
    const data = await api(`/cats${SLASH}?page=${page}&limit=${limit}&sort_by=created_at&order=desc`);
    const pageItems = Array.isArray(data) ? data : (data.items ?? []);
    items.push(...pageItems);
    total = Array.isArray(data) ? pageItems.length : (data.total ?? pageItems.length);
    if (Array.isArray(data) || !data.items || pageItems.length < limit) break;
    page += 1;
  }
  allCatsCache = items;
  return items;
}

// ---------- Info pages (Home, For buyers, For breeders, Contacts) ----------

// Paths are relative to API_URL. Change them to match your core/urls.py.
const PAGE_ENDPOINTS = {
  home: "/",
  buyers: "/for-buyers/",
  sellers: "/for-breeders/",
  contacts: "/contacts/",
};
const pagesLoaded = {};

function renderPage(view, data) {
  const root = $(`view-${view}`);
  const setText = (selector, text) => {
    const el = root.querySelector(selector);
    if (el) el.textContent = text ?? "";
  };
  if (data.title) setText("[data-page-title]", data.title);
  if (data.intro) setText("[data-page-intro]", data.intro);
  setText("[data-page-tagline]", data.tagline);

  root.querySelector("[data-page-sections]").innerHTML = (data.sections ?? [])
    .map((s) => {
      const text = s.text ? `<p>${escapeHtml(s.text)}</p>` : "";
      const items = (s.items ?? []).length ?
        `<ul class="about-items">${s.items
            .map((i) => `<li><strong>${escapeHtml(i.title)}</strong><span>${escapeHtml(i.text)}</span></li>`)
            .join("")}</ul>` :
        "";
      return `<section class="about-block"><h3>${escapeHtml(s.heading)}</h3>${text}${items}</section>`;
    })
    .join("");
}

async function loadPage(view) {
  if (pagesLoaded[view]) return;
  const message = $(`view-${view}`).querySelector("[data-page-message]");
  message.textContent = "Loading...";
  try {
    renderPage(view, await api(PAGE_ENDPOINTS[view]));
    pagesLoaded[view] = true;
    message.textContent = "";
  } catch (err) {
    message.textContent = `Could not load this page: ${err.message}`;
  }
}

// ---------- Cat fact (Home) ----------

const CAT_FACT_PATH = "/cat-fact/";
const CAT_FACT_INTERVAL = 5 * 60 * 1000; // every 5 minutes
let catFactLoadedAt = 0;
let catFactPromise = null;

async function loadCatFact() {
  if (catFactPromise) return catFactPromise;
  const el = $("cat-fact");
  if (!el) return;
  const button = $("cat-fact-refresh");
  if (button) button.disabled = true;

  catFactPromise = (async () => {
    try {
      const data = await request(CAT_FACT_PATH, {
        auth: false
      });
      const fact = typeof data?.fact === "string" ? data.fact.trim() : "";
      if (!fact) throw new Error("Empty cat fact");
      el.textContent = fact;
      el.classList.remove("cat-fact-error");
      catFactLoadedAt = Date.now();
    } catch (err) {
      // Keep the previous fact if we already have one; otherwise explain the failure.
      if (!catFactLoadedAt) {
        el.textContent = "Could not load a cat fact right now. Please try again later.";
        el.classList.add("cat-fact-error");
      }
    } finally {
      catFactPromise = null;
      if (button) button.disabled = false;
    }
  })();

  return catFactPromise;
}

// ---------- Коти ----------

function formatErrors(err) {
  let d = err.data;
  // Обробник винятків загортає помилки валідації: {message, errors: {...}}
  if (d && typeof d === "object" && d.errors && typeof d.errors === "object" && !Array.isArray(d.errors)) {
    d = d.errors;
  }
  if (d && typeof d === "object" && !Array.isArray(d) && !d.message && !d.detail) {
    return Object.entries(d)
      .map(([k, v]) => `${k}: ${(Array.isArray(v) ? v : [v]).map(translateServerText).join(" ")}`)
      .join("; ");
  }
  return translateServerText(err.message);
}

// Заповнюємо списки порід, заводчиків і країн для фільтрів
async function loadBreeds() {
  try {
    const breeds = await api(`/breeds${SLASH}`);
    breedsCache = breeds;
    const breedOptions = breeds
      .map((b) => `<option value="${b.id}">${escapeHtml(b.name)}</option>`)
      .join("");
    $("filter-breed").innerHTML = `<option value="">All breeds</option>` + breedOptions;
    if ($("ai-match-breed")) {
      $("ai-match-breed").innerHTML = `<option value="">Any breed</option>` + breedOptions;
    }
  } catch (err) {
    console.error("Could not load breeds:", err.message);
  }
}

async function loadBreederFilters() {
  try {
    const breeders = await api(`/breeders${SLASH}`);
    breedersForFormCache = breeders;
    $("filter-breeder").innerHTML =
      `<option value="">All breeders</option>` +
      breeders.map((b) => `<option value="${b.id}">${escapeHtml(b.name)}</option>`).join("");

    // Країни приходять або рядком ("UA"), або об'єктом {code, name}
    const byCode = new Map();
    const regionNames = typeof Intl !== "undefined" && Intl.DisplayNames ?
      new Intl.DisplayNames(["en"], {
        type: "region"
      }) :
      null;
    breeders.forEach((b) => {
      const value = b.country_code;
      const code = typeof value === "string" ? value : value?.code;
      if (!code) return;
      let name = typeof value === "object" && value.name ? value.name : code;
      if (name === code && regionNames) {
        try {
          name = regionNames.of(code) ?? code;
        } catch (e) {
          /* невідомий код лишаємо як є */
        }
      }
      byCode.set(code, name);
    });
    const countries = [...byCode].sort((a, b) => a[1].localeCompare(b[1]));
    const countryOptions = countries
      .map(([code, name]) => `<option value="${escapeHtml(code)}">${escapeHtml(name)}</option>`)
      .join("");
    $("filter-country").innerHTML = `<option value="">All countries</option>` + countryOptions;
    if ($("ai-match-country")) {
      $("ai-match-country").innerHTML = `<option value="">Any country</option>` + countryOptions;
    }
  } catch (err) {
    console.error("Could not load breeders for filters:", err.message);
  }
}

function filterValue(id) {
  return $(id).value.trim();
}

function renderPagination(page, limit, total) {
  const totalPages = Math.max(1, Math.ceil(total / limit));
  $("pagination").hidden = totalPages <= 1;
  $("page-info").textContent = `Page ${page} of ${totalPages} (total: ${total})`;
  $("page-prev").disabled = page <= 1;
  $("page-next").disabled = page >= totalPages;
  $("page-prev").onclick = () => loadCats(page - 1);
  $("page-next").onclick = () => loadCats(page + 1);
}

async function loadCats(page = 1) {
  const message = $("cats-message");
  const container = $("cats");

  // Перевірка діапазонів до запиту
  const minPrice = filterValue("filter-min-price");
  const maxPrice = filterValue("filter-max-price");
  if (minPrice && maxPrice && Number(minPrice) > Number(maxPrice)) {
    message.textContent = "Minimum price cannot be greater than maximum price.";
    return;
  }

  catsPage = page;
  message.textContent = "Loading...";
  container.innerHTML = "";

  const params = new URLSearchParams();
  params.set("page", String(page));
  params.set("limit", $("filter-limit").value);
  params.set("sort_by", $("filter-sort-by").value);
  params.set("order", $("filter-order").value);
  const optional = {
    search: filterValue("filter-search"),
    breed_id: $("filter-breed").value,
    breeder_id: $("filter-breeder").value,
    country_code: $("filter-country").value, // код країни, напр. UA
    status: $("filter-status").value,
    min_price: minPrice,
    max_price: maxPrice,
  };
  for (const [key, value] of Object.entries(optional)) {
    if (value !== "") params.set(key, value);
  }

  try {
    const data = await api(`/cats${SLASH}?${params}`);
    const allCats = data.items ?? data; // працює і з пагінацією, і зі звичайним масивом
    if (data.items && page > 1 && !allCats.length) {
      const lastPage = Math.max(1, Math.ceil(data.total / Number(params.get("limit"))));
      if (lastPage < page) return loadCats(lastPage);
    }

    const cats = allCats;
    message.textContent = cats.length ? "" : "No cats found for these filters.";
    container.innerHTML = cats
      .map(
        (cat) => `
        <article class="card" data-id="${cat.id}" tabindex="0">
          ${favButtonHtml(cat.id)}
          <img src="${escapeHtml(cat.photo_url)}" alt="${escapeHtml(cat.name)}">
          <h3>${escapeHtml(cat.name)}</h3>
          ${cat.breed ? `<p>${escapeHtml(cat.breed.name)}</p>` : ""}
          <p>Sex: ${cat.sex === "female" ? "Female" : "Male"}</p>
          ${priceHtml(cat)}
          <p class="status ${cat.status}">${STATUS_LABELS[cat.status] ?? cat.status}</p>
        </article>`
      )
      .join("");
    if (data.items) renderPagination(data.page ?? page, data.limit ?? Number($("filter-limit").value), data.total ?? allCats.length);
    else $("pagination").hidden = true;
  } catch (err) {
    $("pagination").hidden = true;
    message.textContent = `Could not load cats: ${formatErrors(err)}`;
  }
}

// ---------- AI Smart Match ----------

function matchCardHtml(match) {
  const cat = match.cat;
  const reasons = (match.reasons ?? []).length ?
    `<ul class="match-reasons">${match.reasons
        .map((reason) => `<li>${escapeHtml(reason)}</li>`)
        .join("")}</ul>` :
    "";
  return `
    <article class="card" data-id="${cat.id}" tabindex="0">
      ${favButtonHtml(cat.id)}
      <img src="${escapeHtml(cat.photo_url)}" alt="${escapeHtml(cat.name)}">
      <h3>${escapeHtml(cat.name)}</h3>
      ${cat.breed ? `<p>${escapeHtml(cat.breed.name)}</p>` : ""}
      <p>Sex: ${cat.sex === "female" ? "Female" : "Male"}</p>
      ${priceHtml(cat)}
      ${reasons}
    </article>`;
}

function setAiMatchMessage(text) {
  const el = $("ai-match-message");
  el.textContent = text;
  el.hidden = !text;
}

let aiMatchBusy = false;

async function findMatches(e) {
  e.preventDefault();
  if (aiMatchBusy) return;

  const form = $("ai-match-form");
  clearFormErrors(form);

  const preferences = form.elements.preferences.value.trim();
  if (!preferences) {
    showFieldError(form, "preferences", "Describe what you are looking for.");
    return;
  }
  const body = {
    preferences
  };

  const breedId = form.elements.breed_id.value;
  if (breedId !== "") body.breed_id = Number(breedId);

  const sex = form.elements.sex.value;
  if (sex) body.sex = sex;

  const maxPrice = form.elements.max_price.value.trim();
  if (maxPrice !== "") {
    const value = Number(maxPrice);
    if (!Number.isInteger(value) || value < 0) {
      showFieldError(form, "max_price", "Enter a non-negative whole number.");
      return;
    }
    body.max_price = value;
  }

  const countryCode = form.elements.country_code.value.trim().toUpperCase();
  if (countryCode) body.country_code = countryCode;

  const submit = $("ai-match-submit");
  aiMatchBusy = true;
  submit.disabled = true;
  submit.textContent = "Searching...";
  $("ai-match-results").innerHTML = "";
  setAiMatchMessage("Looking for the perfect match...");

  try {
    const data = await request("/ai/match/", {
      method: "POST",
      body,
      auth: false
    });
    const matches = data.matches ?? [];
    if (!matches.length) {
      setAiMatchMessage("No cats matched your preferences. Try changing the filters.");
      return;
    }
    setAiMatchMessage(`Found ${data.count ?? matches.length} ${matches.length === 1 ? "match" : "matches"}.`);
    $("ai-match-results").innerHTML = matches.map(matchCardHtml).join("");
  } catch (err) {
    setAiMatchMessage("");
    if (err.status === 429) {
      form.querySelector(".form-error").textContent = "Too many requests. Please try again in a minute.";
    } else if (err.status === 503) {
      form.querySelector(".form-error").textContent = "AI match is temporarily unavailable. Please try again later.";
    } else {
      showServerErrors(form, err);
    }
  } finally {
    aiMatchBusy = false;
    submit.disabled = false;
    submit.textContent = "Find a cat";
  }
}

function openCatFromMatch(e) {
  const card = e.target.closest(".card");
  if (card) openCat(card.dataset.id, {
    reset: true
  });
}

async function openCat(id, options = {}) {
  const {
    reset = false, push = true, popHistory = false
  } = options;
  const previousId = currentCatId;
  if (reset) {
    catHistory = [];
    catDialogOriginBreederId = null;
  }
  let nextHistory = [...catHistory];
  if (push && previousId && String(previousId) !== String(id)) nextHistory.push(String(previousId));

  currentCatId = id;
  const details = $("cat-details");
  details.textContent = "Loading...";
  $("cat-dialog").showModal();
  try {
    const cat = await api(`/cats/${id}${SLASH}`);
    if (currentCatId !== id) return;
    if (popHistory) nextHistory.pop();
    catHistory = nextHistory;

    const breederCountry = countryName(cat.breeder);
    const breederPlace = [cat.breeder.city, breederCountry].filter(Boolean).map(escapeHtml).join(", ");
    const me = await loadMe();
    if (currentCatId !== id) return;
    const canManage = Boolean(me?.is_staff);
    const showActions = catHistory.length || catDialogOriginBreederId || canManage;
    details.innerHTML = `
      ${showActions ? `<div class="dialog-actions">
        ${catHistory.length || catDialogOriginBreederId ? `<button type="button" class="btn" id="cat-back">${catHistory.length ? "← Back" : "← Back to breeder"}</button>` : ""}
        ${canManage ? `<button type="button" class="btn" id="cat-edit">Edit cat</button>
        <button type="button" class="btn btn-danger" id="cat-delete">Delete</button>` : ""}
      </div>` : ""}
      <img src="${escapeHtml(cat.photo_url)}" alt="${escapeHtml(cat.name)}">
      <div class="cat-title-row">
        <h2>${escapeHtml(cat.name)}</h2>
        ${favButtonHtml(cat.id, true)}
      </div>
      <p>Breed: ${escapeHtml(cat.breed.name)}</p>
      <p>Sex: ${cat.sex === "female" ? "Female" : "Male"}</p>
      <p>Date of birth: ${escapeHtml(cat.birth_date)}</p>
      ${cat.price == null ? "" : `<p>Price: ${cat.price} UAH</p>`}
      <p>Status: ${STATUS_LABELS[cat.status] ?? cat.status}</p>
      <p>Breeder: <button type="button" class="link-btn" data-breeder-id="${cat.breeder.id}">${escapeHtml(cat.breeder.name)}</button>${breederPlace ? ", " + breederPlace : ""}</p>
      <p>${escapeHtml(cat.description)}</p>
      <section class="section-title">Pedigree</section>
      <div id="cat-pedigree" class="pedigree">Loading...</div>
      <section class="section-title">Siblings</section>
      <div id="cat-siblings" class="grid">Loading...</div>
      ${canManage ? `<section class="section-title">Edit parents</section>
      <form id="cat-parent-form" class="parent-form" novalidate>
        <p class="form-error" id="cat-parent-form-error" role="alert"></p>
        <label class="field">Mother
          <select name="mother_id" disabled><option value="">Loading cats...</option></select>
          <small class="error" data-error-for="mother_id"></small>
        </label>
        <label class="field">Father
          <select name="father_id" disabled><option value="">Loading cats...</option></select>
          <small class="error" data-error-for="father_id"></small>
        </label>
        <button type="submit" class="btn btn-primary btn-block" disabled>Save parents</button>
      </form>` : ""}`;
    const backBtn = $("cat-back");
    if (backBtn) {
      backBtn.onclick = () => {
        const prev = catHistory.length ? catHistory[catHistory.length - 1] : null;
        if (prev) {
          openCat(prev, {
            push: false,
            popHistory: true
          });
        } else if (catDialogOriginBreederId) {
          const breederId = catDialogOriginBreederId;
          const breederDialog = $("breeder-dialog");
          catDialogOriginBreederId = null;
          catHistory = [];
          currentCatId = null;
          $("cat-dialog").close();
          // Якщо дерево заводчика ще відкрите, прокрутка зберігається автоматично.
          if (!breederDialog.open) {
            openBreeder(breederId);
          }
        }
      };
    }
    const editBtn = $("cat-edit");
    if (editBtn) editBtn.onclick = () => openCatForm(cat.id);
    const deleteBtn = $("cat-delete");
    if (deleteBtn) deleteBtn.onclick = () => deleteCat(cat.id, cat.name);
    loadCatPedigree(id);
    loadSiblings(id, cat.breeder ? cat.breeder.id : null);
    if (canManage) setupParentForm(id, cat);
  } catch (err) {
    if (currentCatId === id) details.textContent = `Could not load cat: ${err.message}`;
  }
}

function ancestorLabel(depth, female) {
  if (depth === 0) return female ? "Mother" : "Father";
  if (depth === 1) return female ? "Grandmother" : "Grandfather";
  if (depth === 2) return female ? "Great-grandmother" : "Great-grandfather";
  const times = depth - 1;
  return `${times}× great-${female ? "grandmother" : "grandfather"}`;
}

function pedigreeNodeHtml(node, depth = 0, isRoot = false) {
  if (!node) return `<div class="pedigree-node pedigree-unknown" tabindex="0">Unknown</div>`;
  return `
    ${isRoot
      ? `<div class="pedigree-node pedigree-root sex-${node.sex}">`
      : `<div class="pedigree-node sex-${node.sex}" data-cat-id="${node.id}" tabindex="0">`}
      <img src="${escapeHtml(node.photo_url)}" alt="${escapeHtml(node.name)}">
      <div class="pedigree-info">
        <strong>${escapeHtml(node.name)}</strong>
        <span>${escapeHtml(node.breed)} · ${node.sex === "female" ? "Female" : "Male"}</span>
        <span class="status ${node.status}">${STATUS_LABELS[node.status] ?? node.status}</span>
      </div>
      ${depth >= 4 || (!node.mother && !node.father)
        ? ""
        : `<div class="pedigree-parents">
            ${node.mother ? `<div><span class="pedigree-label">${ancestorLabel(depth, true)}</span>${pedigreeNodeHtml(node.mother, depth + 1)}</div>` : ""}
            ${node.father ? `<div><span class="pedigree-label">${ancestorLabel(depth, false)}</span>${pedigreeNodeHtml(node.father, depth + 1)}</div>` : ""}
          </div>`}
    </div>`;
}

async function loadCatPedigree(id) {
  const el = $("cat-pedigree");
  if (!el) return;
  el.textContent = "Loading...";
  try {
    const node = await api(`/cats/${id}/pedigree${SLASH}`);
    if (currentCatId !== id) return;
    el.innerHTML = pedigreeNodeHtml(node, 0, true); // головна картка: без кліку
  } catch (err) {
    if (currentCatId !== id) return;
    el.textContent = `Could not load pedigree: ${err.message}`;
  }
}

async function loadBreederPedigreesCached(breederId, maxDepth = null) {
  const cacheKey = `${breederId}:${maxDepth ?? "all"}`;
  if (breederPedigreesCache.has(cacheKey)) return breederPedigreesCache.get(cacheKey);
  const params = new URLSearchParams();
  if (maxDepth) params.set("max_depth", String(maxDepth));
  const query = params.toString();
  const path = `/breeders/${breederId}/pedigrees${SLASH}${query ? "?" + query : ""}`;
  const data = await api(path);
  breederPedigreesCache.set(cacheKey, data);
  return data;
}

function searchTreeNode(node, targetId, parent) {
  if (!node) return null;
  if (node.id === targetId) return {
    parent,
    siblings: parent ? (parent.children || []) : []
  };
  for (const child of node.children || []) {
    const found = searchTreeNode(child, targetId, node);
    if (found) return found;
  }
  return null;
}

function findSiblingContext(families, targetId) {
  for (const family of families || []) {
    for (const tree of family.trees || []) {
      const found = searchTreeNode(tree, targetId, null);
      if (found) return found;
    }
  }
  return null;
}

async function loadSiblings(catId, breederId) {
  const el = $("cat-siblings");
  if (!el) return;
  el.innerHTML = `<p class="message">Loading...</p>`;
  if (!breederId) {
    el.innerHTML = `<p class="message">No siblings available.</p>`;
    return;
  }
  try {
    const data = await loadBreederPedigreesCached(breederId);
    const found = findSiblingContext(data.families, Number(catId));
    const siblings = (found?.siblings || []).filter((s) => s.id !== Number(catId));
    if (currentCatId !== catId) return;
    if (!siblings.length) {
      el.innerHTML = `<p class="message">No siblings in this family line.</p>`;
      return;
    }
    el.innerHTML = siblings.map((s) => `
      <article class="card" data-cat-id="${s.id}" tabindex="0">
        ${favButtonHtml(s.id)}
        <img src="${escapeHtml(s.photo_url)}" alt="${escapeHtml(s.name)}">
        <h3>${escapeHtml(s.name)}</h3>
        <p>${escapeHtml(s.breed)}</p>
        <p>Sex: ${s.sex === "female" ? "Female" : "Male"}</p>
        <p class="status ${s.status}">${STATUS_LABELS[s.status] ?? s.status}</p>
      </article>
    `).join("");
  } catch (err) {
    if (currentCatId !== catId) return;
    el.innerHTML = `<p class="message">Could not load siblings: ${escapeHtml(err.message)}</p>`;
  }
}

async function setupParentForm(catId, cat) {
  const form = $("cat-parent-form");
  if (!form) return;
  try {
    const cats = await loadAllCats();
    if (currentCatId !== catId) return;
    const motherSelect = form.elements.mother_id;
    const fatherSelect = form.elements.father_id;
    const mothers = cats
      .filter((c) => c.id !== Number(catId) && c.sex === "female")
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const fathers = cats
      .filter((c) => c.id !== Number(catId) && c.sex === "male")
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
    motherSelect.innerHTML = `<option value="">None</option>` + mothers
      .map((c) => `<option value="${c.id}">${escapeHtml(c.name)} (${escapeHtml(c.breed?.name ?? "")})</option>`)
      .join("");
    fatherSelect.innerHTML = `<option value="">None</option>` + fathers
      .map((c) => `<option value="${c.id}">${escapeHtml(c.name)} (${escapeHtml(c.breed?.name ?? "")})</option>`)
      .join("");
    motherSelect.value = cat.mother ? String(cat.mother.id) : "";
    fatherSelect.value = cat.father ? String(cat.father.id) : "";
    motherSelect.disabled = false;
    fatherSelect.disabled = false;
    const btn = form.querySelector("button[type=submit]");
    if (btn) btn.disabled = false;
  } catch (err) {
    if (currentCatId !== catId) return;
    const errEl = form.querySelector(".form-error");
    if (errEl) errEl.textContent = `Could not load cats: ${err.message}`;
  }
  form.addEventListener("submit", handleParentSubmit);
}

async function handleParentSubmit(e) {
  e.preventDefault();
  const form = e.target;
  clearFormErrors(form);
  const catId = currentCatId;
  if (!catId) return;
  const motherVal = form.elements.mother_id.value;
  const fatherVal = form.elements.father_id.value;
  const body = {
    mother_id: motherVal === "" ? null : Number(motherVal),
    father_id: fatherVal === "" ? null : Number(fatherVal),
  };
  setBusy(form, true);
  try {
    await request(`/cats/${catId}${SLASH}`, {
      method: "PATCH",
      body
    });
    allCatsCache = null;
    breederPedigreesCache.clear();
    await openCat(catId, {
      push: false
    });
    const details = $("cat-details");
    const note = document.createElement("p");
    note.className = "message";
    note.textContent = "Parents updated.";
    details.prepend(note);
  } catch (err) {
    if (err.status === 403) {
      const fe = form.querySelector(".form-error");
      if (fe) fe.textContent = "You don't have permission to edit this cat.";
    } else {
      showServerErrors(form, err);
    }
  } finally {
    setBusy(form, false);
  }
}

// ---------- CRUD котів заводчика ----------

function statusOptionsHtml(selected) {
  return Object.entries(STATUS_LABELS)
    .map(([value, label]) =>
      `<option value="${value}"${value === selected ? " selected" : ""}>${escapeHtml(label)}</option>`)
    .join("");
}

function optionsHtml(items, valueOf, labelOf, selected, placeholder) {
  const head = placeholder != null ?
    `<option value="">${escapeHtml(placeholder)}</option>` :
    "";
  return head + items.map((item) => {
    const value = valueOf(item);
    const selectedAttr = String(value) === String(selected ?? "") ? " selected" : "";
    return `<option value="${escapeAttr(value)}"${selectedAttr}>${escapeHtml(labelOf(item))}</option>`;
  }).join("");
}

function todayIso() {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

function catFieldsHtml(cat, {
  selectBreeder,
  breeds,
  breeders,
  cats
}) {
  const selectedBreed = cat?.breed?.id ?? "";
  const selectedMother = cat?.mother?.id ?? "";
  const selectedFather = cat?.father?.id ?? "";
  const selectedBreeder = cat?.breeder?.id ?? "";
  const status = cat?.status ?? "available";
  const mothers = cats.filter((c) => c.sex === "female" && (!cat || c.id !== cat.id));
  const fathers = cats.filter((c) => c.sex === "male" && (!cat || c.id !== cat.id));

  const breederField = selectBreeder ?
    `<label class="field">Breeder *
        <select name="breeder_id">
          ${optionsHtml(breeders, (b) => b.id, (b) => b.name, selectedBreeder, "Choose a breeder")}
        </select>
        <small class="error" data-error-for="breeder_id"></small>
      </label>` :
    "";

  return `
    ${breederField}
    <label class="field">Name *
      <input name="name" type="text" maxlength="100" value="${escapeAttr(cat?.name ?? "")}">
      <small class="error" data-error-for="name"></small>
    </label>
    <label class="field">Sex *
      <select name="sex">
        <option value="">Choose sex</option>
        <option value="female"${cat?.sex === "female" ? " selected" : ""}>Female</option>
        <option value="male"${cat?.sex === "male" ? " selected" : ""}>Male</option>
      </select>
      <small class="error" data-error-for="sex"></small>
    </label>
    <label class="field">Breed *
      <select name="breed_id">
        ${optionsHtml(breeds, (b) => b.id, (b) => b.name, selectedBreed, "Choose a breed")}
      </select>
      <small class="error" data-error-for="breed_id"></small>
    </label>
    <label class="field">Date of birth *
      <input name="birth_date" type="date" max="${todayIso()}" value="${escapeAttr(cat?.birth_date ?? "")}">
      <small class="error" data-error-for="birth_date"></small>
    </label>
    <label class="field">Status *
      <select name="status">${statusOptionsHtml(status)}</select>
      <small class="error" data-error-for="status"></small>
    </label>
    <label class="field">Price, UAH <span class="hint">(required unless “Not for sale”)</span>
      <input name="price" type="number" min="0" step="1" value="${cat?.price == null ? "" : escapeAttr(cat.price)}">
      <small class="error" data-error-for="price"></small>
    </label>
    <label class="field">Photo URL *
      <input name="photo_url" type="url" maxlength="200" placeholder="https://..." value="${escapeAttr(cat?.photo_url ?? "")}">
      <small class="error" data-error-for="photo_url"></small>
    </label>
    <label class="field">Description
      <textarea name="description" rows="4">${escapeHtml(cat?.description ?? "")}</textarea>
      <small class="error" data-error-for="description"></small>
    </label>
    <label class="field">Mother
      <select name="mother_id">
        ${optionsHtml(mothers, (c) => c.id, (c) => `${c.name} (${c.breed?.name ?? ""})`, selectedMother, "None")}
      </select>
      <small class="error" data-error-for="mother_id"></small>
    </label>
    <label class="field">Father
      <select name="father_id">
        ${optionsHtml(fathers, (c) => c.id, (c) => `${c.name} (${c.breed?.name ?? ""})`, selectedFather, "None")}
      </select>
      <small class="error" data-error-for="father_id"></small>
    </label>`;
}

function validateCat(v, selectBreeder) {
  const errors = {};
  const name = v.name.trim();
  if (!name) errors.name = "Enter a name.";
  else if (name.length > 100) errors.name = "At most 100 characters.";

  if (!["female", "male"].includes(v.sex)) errors.sex = "Choose sex.";
  if (!v.breed_id) errors.breed_id = "Choose a breed.";

  if (!v.birth_date) errors.birth_date = "Choose the date of birth.";
  else if (v.birth_date > todayIso()) errors.birth_date = "Birth date cannot be in the future.";

  if (!Object.keys(STATUS_LABELS).includes(v.status)) errors.status = "Choose a status.";

  const rawPrice = v.price.trim();
  if (rawPrice === "") {
    if (v.status !== "not_for_sale") errors.price = "Enter a price for cats that are for sale.";
  } else {
    const price = Number(rawPrice);
    if (!Number.isInteger(price) || price < 0) errors.price = "Enter a non-negative whole number.";
  }

  const photo = v.photo_url.trim();
  if (!photo) errors.photo_url = "Enter a photo URL.";
  else if (!/^https?:\/\/.+/i.test(photo)) {
    errors.photo_url = "Enter a full URL starting with http:// or https://.";
  }

  if (selectBreeder && !v.breeder_id) errors.breeder_id = "Choose a breeder.";
  if (v.mother_id && v.father_id && v.mother_id === v.father_id) {
    errors.father_id = "Mother and father must be different cats.";
  }
  return errors;
}

function catBody(v, selectBreeder) {
  const body = {
    name: v.name.trim(),
    sex: v.sex,
    breed_id: Number(v.breed_id),
    birth_date: v.birth_date,
    price: v.price.trim() === "" ? null : Number(v.price),
    description: v.description.trim(),
    photo_url: v.photo_url.trim(),
    status: v.status,
    mother_id: v.mother_id ? Number(v.mother_id) : null,
    father_id: v.father_id ? Number(v.father_id) : null,
  };
  if (selectBreeder) body.breeder_id = Number(v.breeder_id);
  return body;
}

function invalidateCatCaches() {
  allCatsCache = null;
  breederPedigreesCache.clear();
}

async function refreshAfterCatChange(catId, {
  deleted = false,
  notice = ""
} = {}) {
  invalidateCatCaches();

  if (!$("view-my-cats").hidden) await loadMyCats(notice);
  if (!$("view-cats").hidden) await loadCats(catsPage);
  else catsLoaded = false;
  if (!deleted && $("cat-dialog").open && String(currentCatId) === String(catId)) {
    await openCat(catId, {
      push: false
    });
  }
  if ($("breeder-dialog").open && currentBreederId) {
    await openBreeder(currentBreederId);
  }
}

async function openCatForm(catId = null, {
  own = false,
  status
} = {}) {
  const me = await loadMe();
  if (!me || (own ? !me.breeder_id : !me.is_staff)) return;
  const selectBreeder = !own;

  let cat = null;
  if (catId != null) {
    try {
      cat = await api(`/cats/${catId}${SLASH}`);
    } catch (err) {
      alert(`Could not load the cat: ${formatErrors(err)}`);
      return;
    }
    if (own && cat.breeder?.id !== me.breeder_id) {
      alert("You can only edit your own cats.");
      return;
    }
  }

  try {
    if (!breedsCache) await loadBreeds();
    if (!breedsCache) throw new Error("Could not load breeds.");
    if (selectBreeder && !breedersForFormCache) await loadBreederFilters();
    if (selectBreeder && !breedersForFormCache) throw new Error("Could not load breeders.");
    const cats = await loadAllCats();
    if (meCache?.id !== me.id || (own && $("view-my-cats").hidden)) return;

    const dialog = $("cat-form-dialog");
    if (dialog.open) return;
    const form = $("cat-form");
    form.dataset.catId = cat ? String(cat.id) : "";
    form.dataset.userId = String(me.id);
    form.dataset.own = String(own);
    $("cat-form-title").textContent = cat ? "Edit cat" : "Add a cat";
    $("cat-form-fields").innerHTML = catFieldsHtml(cat, {
      selectBreeder,
      breeds: breedsCache ?? [],
      breeders: breedersForFormCache ?? [],
      cats,
    });
    clearFormErrors(form);
    if (status) {
      form.elements.status.value = status;
      showFieldError(form, "price", "Enter a price to change the status.");
    }
    form.onsubmit = handleCatFormSubmit;
    dialog.showModal();
  } catch (err) {
    alert(`Could not prepare the form: ${formatErrors(err)}`);
  }
}

async function handleCatFormSubmit(e) {
  e.preventDefault();
  const form = e.currentTarget;
  clearFormErrors(form);

  const me = await loadMe();
  if (!me || String(me.id) !== form.dataset.userId) return;
  const own = form.dataset.own === "true";
  if (own ? !me.breeder_id : !me.is_staff) return;
  const selectBreeder = !own;

  const v = Object.fromEntries(new FormData(form).entries());
  const errors = validateCat(v, selectBreeder);
  if (Object.keys(errors).length) {
    for (const [name, text] of Object.entries(errors)) showFieldError(form, name, text);
    return;
  }

  const catId = form.dataset.catId;
  const payload = catBody(v, selectBreeder);
  if (own && me.is_staff && !catId) payload.breeder_id = me.breeder_id;
  setBusy(form, true);
  try {
    const data = await request(catId ? `/cats/${catId}${SLASH}` : `/cats${SLASH}`, {
      method: catId ? "PATCH" : "POST",
      body: payload,
    });
    const savedId = catId ? Number(catId) : data.id;
    $("cat-form-dialog").close();
    const notice = catId ? "Cat saved." : "Cat added.";
    if ($("profile-dialog").open) await openProfile({
      notice
    });
    await refreshAfterCatChange(savedId, {
      notice
    });
  } catch (err) {
    if (err.status === 403) {
      form.querySelector(".form-error").textContent = "You don't have permission to change this cat.";
    } else {
      showServerErrors(form, err);
    }
  } finally {
    setBusy(form, false);
  }
}

async function deleteCat(catId, name = "this cat") {
  if (!confirm(`Delete "${name}"? The cat will be removed from the catalogue and from family trees.`)) return;
  try {
    await request(`/cats/${catId}${SLASH}`, {
      method: "DELETE"
    });
    if ($("cat-dialog").open && String(currentCatId) === String(catId)) {
      $("cat-dialog").close();
    }
    await refreshAfterCatChange(Number(catId), {
      deleted: true,
      notice: `"${name}" was deleted.`
    });
  } catch (err) {
    alert(`Could not delete the cat: ${formatErrors(err)}`);
  }
}

async function changeCatStatus(select) {
  const catId = select.dataset.catStatus;
  const cat = myCats.find((c) => String(c.id) === catId);
  if (!cat) return;

  const previous = cat.status;
  const next = select.value;
  if (next === previous) return;

  if (next !== "not_for_sale" && cat.price == null) {
    select.value = previous;
    openCatForm(catId, {
      own: true,
      status: next
    });
    return;
  }

  select.disabled = true;
  try {
    await request(`/cats/${catId}${SLASH}`, {
      method: "PATCH",
      body: {
        status: next
      }
    });
    await refreshAfterCatChange(Number(catId), {
      notice: `"${cat.name}" is now ${STATUS_LABELS[next] ?? next}.`,
    });
  } catch (err) {
    select.value = previous;
    alert(`Could not change the status: ${formatErrors(err)}`);
  } finally {
    select.disabled = false;
  }
}

// ---------- Заводчики ----------

async function loadBreeders() {
  const message = $("breeders-message");
  const container = $("breeders");
  message.textContent = "Loading...";
  try {
    const breeders = await api(`/breeders${SLASH}`);
    message.textContent = breeders.length ? "" : "No breeders yet.";
    container.innerHTML = breeders
      .map(
        (b) => `
        <article class="card" data-id="${b.id}" tabindex="0">
          <h3>${escapeHtml(b.name)}</h3>
          <p>${escapeHtml(countryName(b))}${b.city ? ", " + escapeHtml(b.city) : ""}</p>
        </article>`
      )
      .join("");
  } catch (err) {
    message.textContent = `Could not load breeders: ${err.message}`;
  }
}

async function openBreeder(id) {
  currentBreederId = id;
  const details = $("breeder-details");
  details.textContent = "Loading...";
  $("breeder-dialog").showModal();
  try {
    const b = await api(`/breeders/${id}${SLASH}`);
    if (currentBreederId !== id) return;
    currentBreederData = b;
    const phone = b.phone ?
      `<p>Phone: <a href="tel:${escapeHtml(b.phone)}">${escapeHtml(b.phone)}</a></p>` :
      "";
    const email = b.email ?
      `<p>Email: <a href="mailto:${escapeHtml(b.email)}">${escapeHtml(b.email)}</a></p>` :
      "";

    const staff = Boolean(tokens.access && (await loadMe())?.is_staff);
    if (currentBreederId !== id) return;
    const ownedCats = (b.cats ?? []).filter((cat) => cat.status !== "sold");
    const cats = ownedCats
      .map(
        (cat) => `
        <article class="card" data-cat-id="${cat.id}" tabindex="0">
          <img src="${escapeHtml(cat.photo_url)}" alt="${escapeHtml(cat.name)}">
          <h3>${escapeHtml(cat.name)}</h3>
          ${cat.breed ? `<p>${escapeHtml(cat.breed.name)}</p>` : ""}
          <p>Sex: ${cat.sex === "female" ? "Female" : "Male"}</p>
          ${priceHtml(cat)}
          <p class="status ${cat.status}">${STATUS_LABELS[cat.status] ?? cat.status}</p>
        </article>`
      )
      .join("");

    details.innerHTML = `
      ${staff ? `<div class="admin-actions">
        <button type="button" class="btn" data-breeder-admin="edit">Edit breeder</button>
        <button type="button" class="btn btn-danger" data-breeder-admin="delete">Delete breeder</button>
      </div>
      <p class="form-error" id="breeder-admin-error" role="alert"></p>` : ""}
      <h2>${escapeHtml(b.name)}</h2>
      <p>Country: ${escapeHtml(countryName(b))}</p>
      ${b.city ? `<p>City: ${escapeHtml(b.city)}</p>` : ""}
      ${phone}
      ${email}
      ${b.description ? `<p>${escapeHtml(b.description)}</p>` : ""}
      <h3 class="section-title">Breeder's cats (${ownedCats.length})</h3>
      ${cats ? `<div class="grid">${cats}</div>` : `<p class="message">No cats yet.</p>`}
      <div class="depth-control">
        <span class="depth-label">Generations to show:</span>
        <div class="depth-presets">
          <button type="button" class="btn depth-preset" data-depth="">All</button>
          <button type="button" class="btn depth-preset" data-depth="1">1</button>
          <button type="button" class="btn depth-preset" data-depth="3">3</button>
          <button type="button" class="btn depth-preset" data-depth="5">5</button>
        </div>
        <label class="field depth-custom">
          <input id="pedigree-depth" type="text" inputmode="numeric" pattern="[0-9]*" placeholder="custom">
        </label>
        <p class="form-error" id="pedigree-depth-error" role="alert"></p>
      </div>
      <section class="section-title">Family lines</section>
      <div id="breeder-families" class="families"><p class="message">Loading...</p></div>
      <section class="section-title">Alumni (sold)</section>
      <div id="breeder-alumni" class="grid"><p class="message">Loading...</p></div>`;
    const depthInput = $("pedigree-depth");
    const depthError = $("pedigree-depth-error");
    const setActivePreset = (value) => {
      document.querySelectorAll(".depth-preset").forEach((btn) => {
        const btnValue = btn.dataset.depth === "" ? null : Number(btn.dataset.depth);
        btn.classList.toggle("active", btnValue === value);
      });
    };
    const applyDepth = (value) => {
      if (value === null) {
        if (depthInput) depthInput.value = "";
        if (depthError) depthError.textContent = "";
        setActivePreset(null);
        loadBreederFamilies(id, null);
        return;
      }
      if (!Number.isInteger(value) || value < 1 || value > 50) {
        if (depthError) depthError.textContent = "Enter an integer from 1 to 50, or leave empty for all.";
        return;
      }
      if (depthError) depthError.textContent = "";
      if (depthInput) depthInput.value = String(value);
      setActivePreset(value);
      loadBreederFamilies(id, value);
    };
    document.querySelectorAll(".depth-preset").forEach((btn) => {
      btn.addEventListener("click", () => {
        const value = btn.dataset.depth === "" ? null : Number(btn.dataset.depth);
        applyDepth(value);
      });
    });
    if (depthInput) {
      const reload = () => {
        const raw = depthInput.value.trim();
        if (raw === "") {
          applyDepth(null);
          return;
        }
        const value = Number(raw);
        if (!Number.isInteger(value) || value < 1 || value > 50) {
          if (depthError) depthError.textContent = "Enter an integer from 1 to 50, or leave empty for all.";
          return;
        }
        applyDepth(value);
      };
      depthInput.addEventListener("change", reload);
      depthInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") reload();
      });
    }
    loadBreederFamilies(id);
    loadBreederAlumni(id);
  } catch (err) {
    if (currentBreederId === id) details.textContent = `Could not load breeder: ${err.message}`;
  }
}

function breederCatCard(cat) {
  return `
    <article class="card" data-cat-id="${cat.id}" tabindex="0">
      ${favButtonHtml(cat.id)}
      <img src="${escapeHtml(cat.photo_url)}" alt="${escapeHtml(cat.name)}">
      <h3>${escapeHtml(cat.name)}</h3>
      ${cat.breed ? `<p>${escapeHtml(cat.breed.name)}</p>` : ""}
      <p>Sex: ${cat.sex === "female" ? "Female" : "Male"}</p>
      ${priceHtml(cat)}
      <p class="status ${cat.status}">${STATUS_LABELS[cat.status] ?? cat.status}</p>
    </article>`;
}

async function loadBreederAlumni(id) {
  const el = $("breeder-alumni");
  if (!el) return;
  el.innerHTML = `<p class="message">Loading...</p>`;
  try {
    const cats = await api(`/breeders/${id}/alumni${SLASH}`);
    if (currentBreederId !== id) return;
    if (!Array.isArray(cats) || !cats.length) {
      el.innerHTML = `<p class="message">No alumni yet.</p>`;
      return;
    }
    el.innerHTML = cats.map(breederCatCard).join("");
  } catch (err) {
    if (currentBreederId !== id) return;
    el.innerHTML = `<p class="message">Could not load alumni: ${escapeHtml(err.message)}</p>`;
  }
}

function groupChildrenByFather(children) {
  const groups = new Map();
  for (const child of children || []) {
    const key = child.father ? child.father.id : null;
    if (!groups.has(key)) groups.set(key, {
      father: child.father || null,
      children: []
    });
    groups.get(key).children.push(child);
  }
  return [...groups.values()];
}

function commonMother(children) {
  const mothers = (children || []).map((child) => child.mother).filter(Boolean);
  if (!mothers.length) return null;
  const firstId = mothers[0].id;
  return mothers.every((mother) => mother.id === firstId) ? mothers[0] : null;
}

function isExternalCat(cat, breederId) {
  return Boolean(
    cat?.breeder_id != null &&
    breederId != null &&
    String(cat.breeder_id) !== String(breederId)
  );
}

function treeCardHtml(cat, extraClass = "", isExternal = false) {
  if (!cat) return "";
  const classes = ["tree-card", extraClass, `sex-${cat.sex}`, isExternal ? "external-cat" : ""]
    .filter(Boolean)
    .join(" ");
  return `<div class="${classes}" data-cat-id="${cat.id}" tabindex="0">
    <img src="${escapeHtml(cat.photo_url)}" alt="${escapeHtml(cat.name)}">
    <div class="tree-info">
      <strong>${escapeHtml(cat.name)}</strong>
      <span>${escapeHtml(cat.breed)} · ${cat.sex === "female" ? "Female" : "Male"}</span>
      <span class="status ${cat.status}">${STATUS_LABELS[cat.status] ?? cat.status}</span>
      ${isExternal ? `<span class="external-badge">Other breeder</span>` : ""}
      ${cat.birth_date ? `<span class="tree-date">${escapeHtml(cat.birth_date)}</span>` : ""}
    </div>
  </div>`;
}

function familyTreeHtml(node, isChild = false, breederId = null) {
  if (!node) return "";
  const groups = groupChildrenByFather(node.children);

  // Листок без дітей: під батьками (isChild) показуємо лише картку,
  // а як корінь дерева — ще й відомих зовнішніх батьків.
  if (!groups.length) {
    if (!isChild && (node.mother || node.father)) {
      const motherCard = node.mother ?
        treeCardHtml(node.mother, "mother-card", isExternalCat(node.mother, breederId)) :
        `<div class="mother-unknown">Mother: Unknown</div>`;
      const fatherCard = node.father ?
        treeCardHtml(node.father, "father-card", isExternalCat(node.father, breederId)) :
        `<div class="father-unknown">Father: Unknown</div>`;
      return `
        <li class="family-unit">
          <div class="parents-row">
            ${motherCard}
            ${fatherCard}
          </div>
          <ul class="tree-children">
            <li class="tree-node">${treeCardHtml(node, "", isExternalCat(node, breederId))}</li>
          </ul>
        </li>`;
    }
    return `
      <li class="tree-node">
        ${treeCardHtml(node, "", isExternalCat(node, breederId))}
      </li>`;
  }

  // Вузол з дітьми: мама ліворуч, батько праворуч, діти під ними.
  // Якщо вузол сам по собі батько (чоловіча стать), показуємо його як батька,
  // а матір беремо з дітей групи, якщо вона в усіх одна.
  const nodeIsMother = node.sex === "female";

  return groups.map((group) => {
    const fatherSource = !nodeIsMother ? node : (group.father || null);
    const fatherCard = fatherSource ?
      treeCardHtml(fatherSource, "father-card", isExternalCat(fatherSource, breederId)) :
      `<div class="father-unknown">Father: Unknown</div>`;
    const motherSource = nodeIsMother ? node : commonMother(group.children);
    const motherCard = motherSource ?
      treeCardHtml(motherSource, "mother-card", isExternalCat(motherSource, breederId)) :
      `<div class="mother-unknown">Mother: Unknown</div>`;
    return `
      <li class="family-unit">
        <div class="parents-row">
          ${motherCard}
          ${fatherCard}
        </div>
        <ul class="tree-children">${group.children.map((child) => familyTreeHtml(child, true, breederId)).join("")}</ul>
      </li>`;
  }).join("");
}

function familyCardHtml(family, breederId = null) {
  const roots = (family.roots || [])
    .map((r) => `<button type="button" class="link-btn" data-cat-id="${r.id}">${escapeHtml(r.name)}</button>`)
    .join(", ") || "—";
  return `
    <article class="family-card">
      <h4>Family</h4>
      <p class="message">${family.cats_count} cats · ${family.generations} generations</p>
      <p>Roots: ${roots}</p>
      <ul class="tree">${(family.trees ?? []).map((tree) => familyTreeHtml(tree, false, breederId)).join("")}</ul>    </article>`;
}

async function loadBreederFamilies(id, maxDepth = null) {
  const el = $("breeder-families");
  if (!el) return;
  el.innerHTML = `<p class="message">Loading...</p>`;
  try {
    const data = await loadBreederPedigreesCached(id, maxDepth);
    if (currentBreederId !== id) return;
    const families = data.families ?? [];
    if (!families.length) {
      el.innerHTML = `<p class="message">No family lines yet.</p>`;
      return;
    }
    el.innerHTML = `<div class="families">${families.map((family) => familyCardHtml(family, id)).join("")}</div>`;
  } catch (err) {
    if (currentBreederId !== id) return;
    el.innerHTML = `<p class="message">Could not load family lines: ${escapeHtml(err.message)}</p>`;
  }
}

// ---------- Авторизація ----------

function renderAuth() {
  const loggedIn = Boolean(tokens.access);
  $("auth-guest").hidden = loggedIn;
  $("auth-user").hidden = !loggedIn;
  $("auth-username").textContent = localStorage.getItem(USERNAME_KEY) ?? "";
  updateRoleUI(); // кнопки «Become a breeder» та «Applications» залежать від ролі
  syncFavourites(); // вкладка й сердечка лише для авторизованих
}

// Видаляє токени на клієнті
function clearSession() {
  tokens.clear();
  meCache = null;
  mePromise = null;
  allCatsCache = null;
  favSynced = false;
  favouritesRequest += 1;
  $("favourites-list").replaceChildren();
  $("my-cats-tab").hidden = true;
  $("cat-form-dialog").close();
  myCatsRequest += 1;
  myCats = [];
  $("my-cats-list").replaceChildren();
  $("my-cats-message").textContent = "";
  $("add-my-cat").disabled = true;
  if (!$("view-my-cats").hidden || !$("view-favourites").hidden) showView("home");
  renderAuth();
}

// Вихід: токени видаляються на клієнті завжди,
// а серверу додатково повідомляємо (на випадок blacklist refresh-токена)
async function logout() {
  const refresh = tokens.refresh;
  const access = tokens.access;
  clearSession();
  if (!refresh) return;
  try {
    await fetch(`${AUTH_URL}${AUTH_PATHS.logout}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(access ? {
          Authorization: `Bearer ${access}`
        } : {}),
      },
      body: JSON.stringify({
        refresh
      }),
    });
  } catch (e) {
    // помилка сервера не заважає виходу на клієнті
  }
}

function clearFormErrors(form) {
  form.querySelectorAll(".error").forEach((el) => (el.textContent = ""));
  form.querySelectorAll("input, select, textarea").forEach((el) => el.classList.remove("invalid"));
  form.querySelector(".form-error").textContent = "";
}

function showFieldError(form, name, text) {
  const el = form.querySelector(`[data-error-for="${name}"]`);
  const input = form.elements[name];
  if (el) el.textContent = text;
  if (input) input.classList.add("invalid");
  if (!el) {
    // немає відповідного поля у формі — показуємо помилку вгорі форми
    const general = form.querySelector(".form-error");
    general.textContent = (general.textContent ? general.textContent + " " : "") + `${name}: ${text}`;
  }
}

// Server messages are already in English
function translateServerText(text) {
  return String(text);
}

function joinMessages(value) {
  const list = Array.isArray(value) ? value : [value];
  return list.map(translateServerText).join(" ");
}

// Розкладає відповідь сервера (400/401) по полях форми
function showServerErrors(form, err) {
  const formError = form.querySelector(".form-error");

  // Сервер недоступний / проблема з мережею або CORS
  if (err instanceof TypeError) {
    formError.textContent = "Could not connect to the server. Make sure the backend is running.";
    return;
  }

  // Бекенд загортає помилки валідації у {message, errors: {...}}
  const data = err.data?.errors ?? err.data;
  if (Array.isArray(data) || typeof data === "string") {
    formError.textContent = joinMessages(data);
    return;
  }

  // Сервер інколи називає поле без суфікса _id (mother, father, breed...)
  const fieldAliases = {
    mother: "mother_id",
    father: "father_id",
    breed: "breed_id",
    breeder: "breeder_id"
  };

  let shownAny = false;
  if (data && typeof data === "object") {
    for (const [key, value] of Object.entries(data)) {
      if (key === "non_field_errors" || key === "detail") continue;
      const field = fieldAliases[key] ?? key;
      if (form.elements[field]) {
        showFieldError(form, field, joinMessages(value));
        shownAny = true;
      }
    }
    // Загальні помилки (non_field_errors, detail), наприклад невірний логін або пароль
    const general = data.non_field_errors ?? data.detail;
    if (general) {
      formError.textContent = joinMessages(general);
      shownAny = true;
    }
  }
  if (!shownAny) {
    formError.textContent = translateServerText(err.message);
  }
}

function validateRegister(v) {
  const errors = {};
  if (!v.username.trim()) errors.username = "Enter a username.";
  else if (v.username.length > 150) errors.username = "At most 150 characters.";

  if (v.first_name.length > 150) errors.first_name = "At most 150 characters.";
  if (v.last_name.length > 150) errors.last_name = "At most 150 characters.";

  if (!v.email.trim()) errors.email = "Enter an email.";
  else if (v.email.length > 254) errors.email = "At most 254 characters.";
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) errors.email = "Invalid email (name@example.com).";

  if (!v.password) errors.password = "Enter a password.";
  else if (v.password.length < 8) errors.password = "At least 8 characters.";
  else if (v.password.length > 128) errors.password = "At most 128 characters.";
  else if (!/[A-Za-z]/.test(v.password) || !/\d/.test(v.password))
    errors.password = "Password must contain letters and digits.";

  if (!v.password_confirmation) errors.password_confirmation = "Repeat the password.";
  else if (v.password !== v.password_confirmation) errors.password_confirmation = "Passwords don't match.";

  return errors;
}

function setBusy(form, busy) {
  form.querySelector("button[type=submit]").disabled = busy;
}

async function doLogin(username, password) {
  const data = await request(AUTH_PATHS.login, {
    method: "POST",
    body: {
      username,
      password
    },
    auth: false,
    base: AUTH_URL,
  });
  tokens.set(data.access, data.refresh);
  localStorage.setItem(USERNAME_KEY, username);
  meCache = null;
  mePromise = null;
  allCatsCache = null;
  favSynced = false;
  renderAuth();
}

// ---------- Дії, що потребують входу ----------

// Дія, яку треба виконати після входу (повернення туди, звідки перенаправило на логін)
let pendingAction = null;

function openLoginDialog(hint) {
  const form = $("login-form");
  clearFormErrors(form);
  if (hint) form.querySelector(".form-error").textContent = hint;
  $("login-dialog").showModal();
}

// Виконує дію, якщо користувач увійшов; інакше відкриває логін і запам'ятовує дію
function requireAuth(action, hint) {
  if (tokens.access) {
    action();
  } else {
    pendingAction = action;
    openLoginDialog(hint);
  }
}

function runPendingAction() {
  const action = pendingAction;
  pendingAction = null;
  if (action) action();
}

// ---------- Профіль ----------

const ROLE_LABELS = {
  user: "User",
  breeder: "Breeder"
};
const APPLICATION_LABELS = {
  pending: "Under review",
  approved: "Approved",
  rejected: "Rejected"
};

// Дані, показані зараз у вікні профілю (потрібні для форми редагування)
let profileState = {
  me: null,
  breeder: null,
  applications: []
};

function formatDate(value) {
  return value ? new Date(value).toLocaleDateString("en-US") : "";
}

function placeHtml(item) {
  return [item.city, countryName(item)].filter(Boolean).map(escapeHtml).join(", ");
}

function applicationSummaryHtml(a) {
  const place = placeHtml(a);
  return `
    <p><strong>${escapeHtml(a.name)}</strong>${place ? ", " + place : ""}</p>
    <p>Phone: ${escapeHtml(a.phone)}</p>
    ${a.description ? `<p>${escapeHtml(a.description)}</p>` : ""}`;
}

let myCats = [];
let myCatsRequest = 0;

async function loadMyCats(notice = "") {
  const requestId = ++myCatsRequest;
  const message = $("my-cats-message");
  const list = $("my-cats-list");
  const add = $("add-my-cat");
  list.inert = true;
  add.disabled = true;
  message.textContent = notice || "Loading...";
  try {
    const breeder = await api(`/breeders/me${SLASH}`);
    if (requestId !== myCatsRequest) return;
    myCats = breeder.cats ?? [];
    list.innerHTML = myCats.map((cat) => `
        <article class="my-cat">
          <img src="${escapeAttr(cat.photo_url)}" alt="${escapeAttr(cat.name)}">
          <div class="my-cat-info">
            <strong>${escapeHtml(cat.name)}</strong>
            <span>${cat.breed ? escapeHtml(cat.breed.name) : "Breed not set"} · ${cat.sex === "female" ? "Female" : "Male"}</span>
            ${cat.price == null ? `<span class="message">No price</span>` : `<span class="price">${cat.price} UAH</span>`}
          </div>
          <label class="field my-cat-status">Status
            <select data-cat-status="${cat.id}">${statusOptionsHtml(cat.status)}</select>
          </label>
          <div class="my-cat-actions">
            <button type="button" class="btn" data-cat-action="edit" data-cat-id="${cat.id}">Edit</button>
            <button type="button" class="btn btn-danger" data-cat-action="delete" data-cat-id="${cat.id}">Delete</button>
          </div>
        </article>`).join("");
    message.textContent = [notice, myCats.length ? "" : "You have no cats yet."].filter(Boolean).join(" ");
    list.inert = false;
    add.disabled = false;
  } catch (err) {
    if (requestId !== myCatsRequest) return;
    myCats = [];
    list.replaceChildren();
    const error = `Could not load your cats: ${formatErrors(err)}`;
    message.textContent = notice ? `${notice} ${error}` : error;
  }
}

$("add-my-cat").addEventListener("click", () => openCatForm(null, {
  own: true
}));
$("my-cats-list").addEventListener("click", (e) => {
  const button = e.target.closest("[data-cat-action]");
  if (!button) return;
  const cat = myCats.find((c) => String(c.id) === button.dataset.catId);
  if (!cat) return;
  if (button.dataset.catAction === "edit") openCatForm(cat.id, {
    own: true
  });
  else deleteCat(cat.id, cat.name);
});
$("my-cats-list").addEventListener("change", (e) => {
  const select = e.target.closest("[data-cat-status]");
  if (select) changeCatStatus(select);
});

function breederBlockHtml(b) {
  const place = placeHtml(b);
  return `
    <section class="section-title">Breeder profile</section>
    <div class="profile-block">
      <h3>${escapeHtml(b.name)}</h3>
      ${place ? `<p>${place}</p>` : ""}
      <p>Phone: ${escapeHtml(b.phone)}</p>
      ${b.email ? `<p>Email: ${escapeHtml(b.email)}</p>` : ""}
      ${b.description ? `<p>${escapeHtml(b.description)}</p>` : `<p class="message">No description yet.</p>`}
      <p class="message">Cats: ${(b.cats ?? []).length}</p>
      <div class="profile-actions">
        <button type="button" class="btn btn-primary" data-profile-action="edit-breeder">Edit profile</button>
        <button type="button" class="btn" data-profile-action="view-breeder" data-id="${b.id}">Public page</button>
      </div>
    </div>`;
}

// Для користувача без профілю заводчика: статус останньої заявки і історія
function applicationBlockHtml(apps) {
  const latest = apps[0];
  const applyButton = (label) => `
    <div class="profile-actions">
      <button type="button" class="btn btn-primary" data-profile-action="apply">${label}</button>
    </div>`;

  let body;
  if (!latest) {
    body = `<p class="message">Want to sell kittens here? Apply to become a breeder. An administrator reviews every application.</p>${applyButton("Become a breeder")}`;
  } else if (latest.status === "pending") {
    body = `
      <p class="notice notice-info">Your application is under review.</p>
      <div class="profile-block">
        ${applicationSummaryHtml(latest)}
        <p class="message">Sent on ${escapeHtml(formatDate(latest.created_at))}</p>
      </div>`;
  } else if (latest.status === "rejected") {
    body = `
      <p class="notice notice-danger">Your last application was rejected.</p>
      ${latest.admin_comment ? `<p><strong>Comment from the administrator:</strong> ${escapeHtml(latest.admin_comment)}</p>` : ""}
      ${applyButton("Apply again")}`;
  } else {
    body = `<p class="notice notice-success">Your application was approved.</p>`;
  }

  const older = apps.slice(1);
  const history = older.length ?
    `<h4>Earlier applications</h4>
       <ul class="app-history">${older.map((a) => `
         <li>
           <span class="status ${escapeHtml(a.status)}">${escapeHtml(APPLICATION_LABELS[a.status] ?? a.status)}</span>
           ${escapeHtml(a.name)}, ${escapeHtml(formatDate(a.created_at))}
           ${a.admin_comment ? `<p class="message">${escapeHtml(a.admin_comment)}</p>` : ""}
         </li>`).join("")}
       </ul>` :
    "";

  return `<section class="section-title">Breeder status</section>${body}${history}`;
}

function profileHtml(u, state, notice) {
  const fullName = [u.first_name, u.last_name].filter(Boolean).join(" ");
  const role = u.is_staff ? "Administrator" : (ROLE_LABELS[u.role] ?? u.role);
  let html = "";
  if (notice) html += `<p class="notice notice-success" role="status">${escapeHtml(notice)}</p>`;
  html += `
    <p><strong>Username:</strong> ${escapeHtml(u.username)}</p>
    <p><strong>Full name:</strong> ${fullName ? escapeHtml(fullName) : "not provided"}</p>
    <p><strong>Email:</strong> ${u.email ? escapeHtml(u.email) : "not provided"}</p>
    <p><strong>Role:</strong> ${escapeHtml(role)}</p>
    ${u.date_joined ? `<p><strong>Registered:</strong> ${escapeHtml(formatDate(u.date_joined))}</p>` : ""}`;

  if (state.error) {
    html += `<p class="notice notice-warn">${escapeHtml(state.error)}</p>`;
  } else if (u.breeder_id && state.breeder) {
    html += breederBlockHtml(state.breeder);
  } else {
    html += applicationBlockHtml(state.applications);
  }

  if (u.is_staff) {
    html += `
      <section class="section-title">Administration</section>
      <div class="profile-actions">
        <button type="button" class="btn" data-profile-action="review">Review breeder applications</button>
        <button type="button" class="btn" data-profile-action="add-cat">Add a cat</button>
      </div>`;
  }
  return html;
}

async function openProfile(options = {}) {
  const notice = options && typeof options.notice === "string" ? options.notice : "";
  const dialog = $("profile-dialog");
  const details = $("profile-details");
  if (!dialog.open) {
    details.textContent = "Loading...";
    dialog.showModal();
  }
  try {
    const u = await request("/users/me/", {
      base: AUTH_URL
    });
    meCache = u; // свіжі дані: роль і breeder_id могли змінитися після схвалення заявки
    if (u.username) localStorage.setItem(USERNAME_KEY, u.username);
    renderAuth();

    const state = {
      me: u,
      breeder: null,
      applications: [],
      error: ""
    };
    try {
      if (u.breeder_id) state.breeder = await api(`/breeders/me${SLASH}`);
      else state.applications = await api(`/breeder-applications/me${SLASH}`);
    } catch (err) {
      if (err.status === 401) throw err;
      state.error = `Could not load breeder information: ${formatErrors(err)}`;
    }
    profileState = state;
    details.innerHTML = profileHtml(u, state, notice);
  } catch (err) {
    if (err instanceof TypeError) {
      details.textContent = "Could not connect to the server.";
    } else if (err.status === 401) {
      dialog.close();
      clearSession();
      pendingAction = openProfile;
      openLoginDialog("Session expired. Please log in again.");
    } else {
      details.textContent = `Could not load profile: ${translateServerText(err.message)}`;
    }
  }
}

$("profile-details").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-profile-action]");
  if (!btn) return;
  switch (btn.dataset.profileAction) {
    case "apply":
      openApplyDialog();
      break;
    case "edit-breeder":
      openBreederEdit();
      break;
    case "view-breeder":
      $("profile-dialog").close();
      openBreeder(btn.dataset.id);
      break;
    case "review":
      $("profile-dialog").close();
      openReview();
      break;
    case "add-cat":
      openCatForm();
      break;
  }
});

// ---------- Заявка на заводчика та редагування профілю заводчика ----------

function breederFieldsHtml() {
  const countries = COUNTRY_CODES
    .map((code) => ({
      code,
      name: countryLabel(code)
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const options = `<option value="">Choose the country</option>` +
    countries.map((c) => `<option value="${c.code}">${escapeHtml(c.name)}</option>`).join("");
  return `
    <label class="field">Name or cattery *
      <input name="name" type="text" maxlength="150">
      <small class="error" data-error-for="name"></small>
    </label>
    <label class="field">Country *
      <select name="country_code">${options}</select>
      <small class="error" data-error-for="country_code"></small>
    </label>
    <label class="field">City *
      <input name="city" type="text" maxlength="150" autocomplete="address-level2">
      <small class="error" data-error-for="city"></small>
    </label>
    <label class="field">Phone *
      <input name="phone" type="tel" maxlength="20" autocomplete="tel">
      <small class="error" data-error-for="phone"></small>
    </label>
    <label class="field">About <span class="hint">(optional, shown on your public page)</span>
      <textarea name="description" rows="4"></textarea>
      <small class="error" data-error-for="description"></small>
    </label>`;
}

function validateBreeder(v) {
  const errors = {};
  if (!v.name.trim()) errors.name = "Enter a name.";
  else if (v.name.length > 150) errors.name = "At most 150 characters.";

  if (!v.country_code) errors.country_code = "Choose a country.";

  if (!v.city.trim()) errors.city = "Enter a city.";
  else if (v.city.length > 150) errors.city = "At most 150 characters.";

  if (!v.phone.trim()) errors.phone = "Enter a phone number.";
  else if (v.phone.length > 20) errors.phone = "At most 20 characters.";
  else if (!/\d/.test(v.phone)) errors.phone = "Phone must contain digits.";

  return errors;
}

function breederBody(v) {
  return {
    name: v.name.trim(),
    country_code: v.country_code,
    city: v.city.trim(),
    phone: v.phone.trim(),
    description: v.description.trim(),
  };
}

// Спільна логіка для форми заявки й форми редагування профілю
function setupBreederForm(formId, {
  send,
  onDone
}) {
  const form = $(formId);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    clearFormErrors(form);

    const v = Object.fromEntries(new FormData(form).entries());
    const errors = validateBreeder(v);
    if (Object.keys(errors).length) {
      for (const [name, text] of Object.entries(errors)) showFieldError(form, name, text);
      return;
    }

    setBusy(form, true);
    try {
      await send(breederBody(v));
      onDone();
    } catch (err) {
      if (err.status === 403) {
        form.querySelector(".form-error").textContent = "You don't have permission to do this.";
      } else {
        showServerErrors(form, err);
      }
    } finally {
      setBusy(form, false);
    }
  });
}

function initBreederForms() {
  const html = breederFieldsHtml();
  document.querySelectorAll("[data-breeder-fields]").forEach((el) => {
    el.innerHTML = html;
  });

  setupBreederForm("apply-form", {
    send: (body) => request(`/breeder-applications${SLASH}`, {
      method: "POST",
      body
    }),
    onDone: () => {
      $("apply-dialog").close();
      openProfile({
        notice: "Application sent. You will see the decision here."
      });
    },
  });

  setupBreederForm("breeder-edit-form", {
    send: (body) => request(
      breederEditTargetId ? `/breeders/${breederEditTargetId}${SLASH}` : `/breeders/me${SLASH}`, {
        method: "PATCH",
        body
      }),
    onDone: () => {
      $("breeder-edit-dialog").close();
      breederPedigreesCache.clear();
      loadBreederFilters();
      if (breederEditTargetId) {
        const id = breederEditTargetId;
        breederEditTargetId = null;
        loadBreeders();
        openBreeder(id);
        return;
      }
      openProfile({
        notice: "Changes saved."
      });
    },
  });
}

async function openApplyDialog() {
  const me = await loadMe();
  if (me && me.breeder_id) {
    openProfile();
    return;
  }

  // Якщо заявка вже на розгляді, нову подати не можна: показуємо статус
  try {
    const apps = await api(`/breeder-applications/me${SLASH}`);
    if (apps[0] && apps[0].status === "pending") {
      openProfile({
        notice: "You already have an application under review."
      });
      return;
    }
  } catch (err) {
    // не вдалося перевірити: сервер все одно відхилить дубль
  }

  const form = $("apply-form");
  form.reset();
  clearFormErrors(form);
  $("apply-dialog").showModal();
}

function openBreederEdit(target = null) {
  // target — об'єкт заводчика (адмін), інакше редагуємо власний профіль
  const b = target && target.id ? target : profileState.breeder;
  breederEditTargetId = target && target.id ? target.id : null;
  if (!b) return;
  const form = $("breeder-edit-form");
  clearFormErrors(form);
  const country = b.country_code && typeof b.country_code === "object" ? b.country_code.code : b.country_code;
  form.elements["name"].value = b.name ?? "";
  form.elements["country_code"].value = country ?? "";
  form.elements["city"].value = b.city ?? "";
  form.elements["phone"].value = b.phone ?? "";
  form.elements["description"].value = b.description ?? "";
  $("breeder-edit-dialog").showModal();
}

// ---------- Адмін: заводчики (редагування/видалення) ----------

$("breeder-details").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-breeder-admin]");
  if (!btn || !currentBreederData) return;
  const b = currentBreederData;
  if (btn.dataset.breederAdmin === "edit") {
    openBreederEdit(b);
    return;
  }
  if (!confirm(`Delete breeder "${b.name}"? This cannot be undone.`)) return;
  const errorEl = $("breeder-admin-error");
  btn.disabled = true;
  try {
    await request(`/breeders/${b.id}${SLASH}`, {
      method: "DELETE"
    });
    $("breeder-dialog").close();
    breederPedigreesCache.clear();
    loadBreeders();
    loadBreederFilters();
  } catch (err) {
    errorEl.textContent = err.status === 409 ?
      "Cannot delete: this breeder still has cats. Remove or reassign them first." :
      formatErrors(err);
    btn.disabled = false;
  }
});

// ---------- Адмін: породи ----------

async function loadBreedsAdmin(notice = "") {
  const list = $("breeds-list");
  const message = $("breeds-message");
  try {
    const breeds = await api(`/breeds${SLASH}`);
    message.textContent = notice || (breeds.length ? "" : "No breeds yet.");
    list.innerHTML = breeds.map((b) => `
      <div class="breed-row" data-id="${b.id}">
        <input type="text" maxlength="150" value="${escapeAttr(b.name)}" aria-label="Breed name">
        <button type="button" class="btn" data-breed-action="save">Save</button>
        <button type="button" class="btn btn-danger" data-breed-action="delete">Delete</button>
      </div>`).join("");
  } catch (err) {
    message.textContent = `Could not load breeds: ${formatErrors(err)}`;
  }
}

function openBreeds() {
  $("breed-add-form").reset();
  $("breeds-message").textContent = "Loading...";
  $("breeds-dialog").showModal();
  loadBreedsAdmin();
}

async function breedsChanged(notice) {
  allCatsCache = null;
  await loadBreedsAdmin(notice);
  loadBreeds(); // оновити фільтри порід
}

$("breed-add-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = e.target.elements.name.value.trim();
  if (!name) {
    $("breeds-message").textContent = "Enter a breed name.";
    return;
  }
  try {
    await request(`/breeds${SLASH}`, {
      method: "POST",
      body: {
        name
      }
    });
    e.target.reset();
    await breedsChanged("Breed added.");
  } catch (err) {
    $("breeds-message").textContent = err.status === 409 ? "A breed with this name already exists." : formatErrors(err);
  }
});

$("breeds-list").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-breed-action]");
  if (!btn) return;
  const row = btn.closest(".breed-row");
  const id = row.dataset.id;
  const name = row.querySelector("input").value.trim();
  try {
    if (btn.dataset.breedAction === "save") {
      if (!name) {
        $("breeds-message").textContent = "Breed name cannot be empty.";
        return;
      }
      await request(`/breeds/${id}${SLASH}`, {
        method: "PATCH",
        body: {
          name
        }
      });
      await breedsChanged("Breed renamed.");
    } else {
      if (!confirm("Delete this breed?")) return;
      await request(`/breeds/${id}${SLASH}`, {
        method: "DELETE"
      });
      await breedsChanged("Breed deleted.");
    }
  } catch (err) {
    $("breeds-message").textContent = err.status === 409 ?
      (btn.dataset.breedAction === "delete" ? "Cannot delete: cats of this breed exist." : "A breed with this name already exists.") :
      formatErrors(err);
  }
});

$("breeds-btn").addEventListener("click", openBreeds);

// ---------- Адмін: розгляд заявок ----------

function setPendingCount(n) {
  const el = $("review-count");
  el.textContent = String(n);
  el.hidden = n === 0;
}

async function refreshPendingCount() {
  try {
    const items = await api(`/breeder-applications/pending${SLASH}`);
    setPendingCount(items.length);
  } catch (err) {
    // лічильник не критичний
  }
}

// Показує або ховає елементи залежно від ролі користувача
async function updateRoleUI() {
  const me = await loadMe();
  const isBreeder = Boolean(tokens.access && me?.breeder_id);
  const isStaff = Boolean(tokens.access && me?.is_staff);
  $("my-cats-tab").hidden = !isBreeder;
  if (!isBreeder && !$("view-my-cats").hidden) showView("home");
  document.querySelectorAll("[data-apply]").forEach((el) => {
    el.hidden = isBreeder;
  });
  $("review-btn").hidden = !isStaff;
  $("breeds-btn").hidden = !isStaff;
  if (isStaff) refreshPendingCount();
}

function reviewCardHtml(a) {
  const place = placeHtml(a);
  return `
    <article class="review-card" data-id="${a.id}">
      <div class="review-head">
        <h3>${escapeHtml(a.name)}</h3>
        <span class="status pending">${escapeHtml(APPLICATION_LABELS.pending)}</span>
      </div>
      ${place ? `<p class="review-meta">${place}</p>` : ""}
      <p class="review-meta">Phone: ${escapeHtml(a.phone)}</p>
      <p class="review-meta">${a.username ? `Applicant: ${escapeHtml(a.username)}, ` : ""}sent on ${escapeHtml(formatDate(a.created_at))}</p>
      ${a.description ? `<p>${escapeHtml(a.description)}</p>` : `<p class="message">No description.</p>`}
      <label class="field">Comment for the applicant <span class="hint">(shown if you reject)</span>
        <textarea rows="2"></textarea>
      </label>
      <p class="form-error" role="alert"></p>
      <div class="review-actions">
        <button type="button" class="btn btn-primary" data-review-action="approve">Approve</button>
        <button type="button" class="btn btn-danger" data-review-action="reject">Reject</button>
      </div>
    </article>`;
}

async function loadPendingApplications(notice = "") {
  const list = $("review-list");
  const message = $("review-message");
  if (!notice) message.textContent = "Loading...";
  try {
    const items = await api(`/breeder-applications/pending${SLASH}`);
    setPendingCount(items.length);
    const empty = items.length ? "" : "No applications are waiting for review.";
    message.textContent = [notice, empty].filter(Boolean).join(" ");
    list.innerHTML = items.map(reviewCardHtml).join("");
  } catch (err) {
    list.innerHTML = "";
    message.textContent = `Could not load applications: ${formatErrors(err)}`;
  }
}

function openReview() {
  $("review-dialog").showModal();
  loadPendingApplications();
}

$("review-list").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-review-action]");
  if (!btn) return;
  const card = btn.closest(".review-card");
  const action = btn.dataset.reviewAction;
  const errorEl = card.querySelector(".form-error");
  errorEl.textContent = "";

  if (action === "approve" && !confirm("Approve this application? A breeder profile will be created for the applicant.")) return;

  const buttons = card.querySelectorAll("button");
  buttons.forEach((b) => {
    b.disabled = true;
  });
  try {
    const body = action === "reject" ? {
        admin_comment: card.querySelector("textarea").value.trim()
      } :
      undefined;
    await request(`/breeder-applications/${card.dataset.id}/${action}${SLASH}`, {
      method: "POST",
      body
    });
    breederPedigreesCache.clear();
    if (action === "approve") loadBreederFilters(); // новий заводчик з'явиться у фільтрах
    loadPendingApplications(action === "approve" ?
      "Application approved. The breeder profile was created." :
      "Application rejected.");
  } catch (err) {
    if (err.status === 409) {
      // заявку вже опрацьовано (наприклад, іншим адміном): оновлюємо список
      loadPendingApplications(err.message);
    } else {
      errorEl.textContent = err instanceof TypeError ?
        "Could not connect to the server." :
        formatErrors(err);
      buttons.forEach((b) => {
        b.disabled = false;
      });
    }
  }
});

// ---------- Підтвердження пошти ----------

// Дані для автоматичного входу після підтвердження (лише в пам'яті сторінки)
let pendingSignup = null;
let resendTimer = null;

// Відлік на кнопці «Send code again»
function startResendCooldown(seconds = 60) {
  const btn = $("resend-code");
  let left = seconds;
  clearInterval(resendTimer);
  btn.disabled = true;
  btn.textContent = `Send code again (${left}s)`;
  resendTimer = setInterval(() => {
    left -= 1;
    if (left <= 0) {
      clearInterval(resendTimer);
      btn.disabled = false;
      btn.textContent = "Send code again";
    } else {
      btn.textContent = `Send code again (${left}s)`;
    }
  }, 1000);
}

function openVerifyDialog() {
  const form = $("verify-form");
  clearFormErrors(form);
  form.reset();
  $("verify-hint").textContent = `We sent a 6-digit code to ${pendingSignup.email}. It is valid for 10 minutes.`;
  startResendCooldown(60);
  $("verify-dialog").showModal();
  form.elements.code.focus();
}

// У полі коду дозволяємо лише цифри
$("verify-form").elements.code.addEventListener("input", (e) => {
  e.target.value = e.target.value.replace(/\D/g, "").slice(0, 6);
});

$("verify-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  clearFormErrors(form);

  if (!pendingSignup) {
    form.querySelector(".form-error").textContent = "Session lost. Please register again.";
    return;
  }

  const code = form.elements.code.value.trim();
  if (!/^\d{6}$/.test(code)) {
    showFieldError(form, "code", "Enter the 6-digit code.");
    return;
  }

  setBusy(form, true);
  try {
    await request(AUTH_PATHS.verify, {
      method: "POST",
      body: {
        email: pendingSignup.email,
        code
      },
      auth: false,
      base: AUTH_URL,
    });
    // Пошту підтверджено: входимо
    await doLogin(pendingSignup.username, pendingSignup.password);
    pendingSignup = null;
    form.reset();
    $("verify-dialog").close();
    runPendingAction();
  } catch (err) {
    showServerErrors(form, err);
  } finally {
    setBusy(form, false);
  }
});

$("resend-code").addEventListener("click", async () => {
  const form = $("verify-form");
  clearFormErrors(form);
  const info = form.querySelector(".form-error");
  if (!pendingSignup) {
    info.textContent = "Session lost. Please register again.";
    return;
  }
  try {
    await request(AUTH_PATHS.resend, {
      method: "POST",
      body: {
        email: pendingSignup.email
      },
      auth: false,
      base: AUTH_URL,
    });
    info.textContent = "A new code was sent. Check your email (and the Spam folder).";
    startResendCooldown(60);
  } catch (err) {
    if (err.status === 429) {
      info.textContent = "Please wait a minute before requesting a new code.";
      startResendCooldown(60);
    } else {
      showServerErrors(form, err);
    }
  }
});

// Закрили вікно підтвердження: зупиняємо відлік
$("verify-dialog").addEventListener("close", () => clearInterval(resendTimer));

$("register-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  clearFormErrors(form);

  const v = Object.fromEntries(new FormData(form).entries());
  const errors = validateRegister(v);
  if (Object.keys(errors).length) {
    for (const [name, text] of Object.entries(errors)) showFieldError(form, name, text);
    return;
  }

  const body = {
    username: v.username.trim(),
    first_name: v.first_name.trim(),
    last_name: v.last_name.trim(),
    email: v.email.trim(),
    password: v.password,
    password_confirmation: v.password_confirmation,
  };

  setBusy(form, true);
  try {
    await request(AUTH_PATHS.register, {
      method: "POST",
      body,
      auth: false,
      base: AUTH_URL
    });
    // Акаунт ще неактивний: спершу підтверджуємо пошту кодом
    pendingSignup = {
      username: body.username,
      password: body.password,
      email: body.email
    };
    form.reset();
    $("register-dialog").close();
    openVerifyDialog();
  } catch (err) {
    showServerErrors(form, err);
  } finally {
    setBusy(form, false);
  }
});

$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  clearFormErrors(form);

  const v = Object.fromEntries(new FormData(form).entries());
  let hasError = false;
  if (!v.username.trim()) {
    showFieldError(form, "username", "Enter a username.");
    hasError = true;
  }
  if (!v.password) {
    showFieldError(form, "password", "Enter a password.");
    hasError = true;
  }
  if (hasError) return;

  setBusy(form, true);
  try {
    await doLogin(v.username.trim(), v.password);
    form.reset();
    $("login-dialog").close();
    runPendingAction();
  } catch (err) {
    showServerErrors(form, err);
  } finally {
    setBusy(form, false);
  }
});

function openRegisterDialog() {
  clearFormErrors($("register-form"));
  $("register-dialog").showModal();
}

$("open-login").addEventListener("click", () => {
  // Авторизованого користувача на сторінку логіну не пускаємо — перенаправляємо на контент
  if (tokens.access) goToContent();
  else openLoginDialog();
});
// Закрили вікно логіну вручну — повертатися нікуди
$("login-dialog").addEventListener("close", () => {
  pendingAction = null;
});
$("open-register").addEventListener("click", openRegisterDialog);
// Registered / logged-in: відкриваємо форму заявки; гість спершу реєструється
document.querySelectorAll("[data-apply]").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (tokens.access) {
      openApplyDialog();
    } else {
      pendingAction = openApplyDialog;
      openRegisterDialog();
    }
  });
});
// Закрили реєстрацію вручну — відкладену дію скасовуємо (крім переходу на логін)
$("register-dialog").addEventListener("close", () => {
  if ($("register-dialog").returnValue !== "switch") pendingAction = null;
});
$("switch-to-login").addEventListener("click", () => {
  $("register-dialog").close("switch");
  openLoginDialog();
});
$("review-btn").addEventListener("click", openReview);
$("logout-btn").addEventListener("click", () => {
  ["profile-dialog", "review-dialog", "apply-dialog", "breeder-edit-dialog", "breeds-dialog", "breeder-dialog"].forEach((id) => $(id).close());
  logout();
});
$("profile-btn").addEventListener("click", () =>
  requireAuth(openProfile, "Log in to view your profile."));

document.querySelectorAll("[data-close]").forEach((btn) => {
  btn.addEventListener("click", () => $(btn.dataset.close).close());
});

// ---------- Навігація ----------

let catsLoaded = false;

function showView(view) {
  if (view === "my-cats" && $("my-cats-tab").hidden) return;
  if (view === "favourites" && $("favourites-tab").hidden) return;
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.view === view));
  document.querySelectorAll("main > section").forEach((sec) => {
    sec.hidden = sec.id !== `view-${view}`;
  });
  const pagePromise = PAGE_ENDPOINTS[view] ? loadPage(view) : Promise.resolve();
  if (view === "cats" && !catsLoaded) {
    catsLoaded = true;
    loadCats(catsPage);
  }
  if (view === "my-cats") loadMyCats();
  if (view === "favourites") loadFavourites();
  if (view === "breeders") loadBreeders();
  window.scrollTo({
    top: 0
  });
  return pagePromise;
}

document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => showView(tab.dataset.view));
});
document.querySelectorAll("[data-go]").forEach((btn) => {
  btn.addEventListener("click", () => showView(btn.dataset.go));
});

// Home → AI Smart Match: open "For buyers" and jump to the AI form.
$("go-ai-match").addEventListener("click", async () => {
  await showView("buyers");
  const title = $("ai-match-title");
  if (!title) return;
  title.scrollIntoView({
    behavior: "smooth",
    block: "start"
  });
  $("ai-match-form")?.querySelector("textarea")?.focus({
    preventScroll: true
  });
});

// Cat fact: manual refresh, automatic refresh every 5 minutes,
// and refresh when returning to the tab if the fact is already stale.
$("cat-fact-refresh").addEventListener("click", () => loadCatFact());
setInterval(loadCatFact, CAT_FACT_INTERVAL);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && Date.now() - catFactLoadedAt >= CAT_FACT_INTERVAL) {
    loadCatFact();
  }
});

// «Редирект» на контент: закриваємо вікна й показуємо каталог котів
function goToContent() {
  document.querySelectorAll("dialog[open]").forEach((d) => d.close());
  showView("cats");
}

// ---------- Події каталогу ----------

$("filter-apply").addEventListener("click", () => loadCats(1));

// Enter у текстових і числових полях застосовує фільтри
["filter-search", "filter-min-price", "filter-max-price"].forEach((id) => {
  $(id).addEventListener("keydown", (e) => {
    if (e.key === "Enter") loadCats(1);
  });
});

// Зміна випадного списку одразу оновлює каталог
["filter-breed", "filter-breeder", "filter-country", "filter-status", "filter-sort-by", "filter-order", "filter-limit"].forEach((id) => {
  $(id).addEventListener("change", () => loadCats(1));
});

$("filter-reset").addEventListener("click", () => {
  document.querySelectorAll(".filters input").forEach((el) => (el.value = ""));
  ["filter-breed", "filter-breeder", "filter-country", "filter-status"].forEach((id) => ($(id).value = ""));
  $("filter-sort-by").value = "created_at";
  $("filter-order").value = "desc";
  $("filter-limit").value = "12";
  loadCats(1);
});

// Події AI Smart Match
$("ai-match-form").addEventListener("submit", findMatches);
$("ai-match-results").addEventListener("click", openCatFromMatch);
$("ai-match-results").addEventListener("keydown", (e) => {
  if (e.key === "Enter") openCatFromMatch(e);
});

$("cats").addEventListener("click", (e) => {
  const card = e.target.closest(".card");
  if (card) openCat(card.dataset.id, {
    reset: true
  });
});
$("cats").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    const card = e.target.closest(".card");
    if (card) openCat(card.dataset.id);
  }
});

$("breeders").addEventListener("click", (e) => {
  const card = e.target.closest(".card");
  if (card) openBreeder(card.dataset.id);
});
$("breeders").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    const card = e.target.closest(".card");
    if (card) openBreeder(card.dataset.id);
  }
});

// Клік на кота у вікні заводчика: закрити це вікно й відкрити кота
function openCatFromBreeder(e) {
  const card = e.target.closest("[data-cat-id]");
  if (!card) return;
  // Залишаємо дерево заводчика відкритим під карткою кота, щоб зберегти прокрутку.
  catDialogOriginBreederId = currentBreederId;
  openCat(card.dataset.catId, {
    reset: true
  });
  catDialogOriginBreederId = currentBreederId;
}
$("breeder-details").addEventListener("click", openCatFromBreeder);
$("breeder-details").addEventListener("keydown", (e) => {
  if (e.key === "Enter") openCatFromBreeder(e);
});

// Клік на заводчика у вікні кота: закрити це вікно й відкрити заводчика
$("cat-details").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-breeder-id]");
  if (!btn) return;
  $("cat-dialog").close();
  openBreeder(btn.dataset.breederId);
});

// Клік по вузлу родоводу: відкрити картку цього кота
$("cat-details").addEventListener("click", (e) => {
  const node = e.target.closest("[data-cat-id]");
  if (!node) return;
  const id = node.dataset.catId;
  if (id && id !== String(currentCatId)) openCat(id);
});

$("dialog-close").addEventListener("click", () => $("cat-dialog").close());
$("cat-dialog").addEventListener("close", () => {
  catHistory = [];
  currentCatId = null;
  catDialogOriginBreederId = null;
});
$("breeder-dialog-close").addEventListener("click", () => $("breeder-dialog").close());

// ---------- Події улюблених ----------

// Перехоплюємо клік по серцю ще до того, як він дійде до обробників карток,
// інакше разом із лайком відкривалося б вікно кота.
document.addEventListener("click", (e) => {
  const btn = e.target.closest(".fav-btn");
  if (!btn) return;
  e.stopPropagation();
  e.preventDefault();
  toggleFavourite(btn.dataset.favId, btn);
}, true);
document.addEventListener("keydown", (e) => {
  if ((e.key === "Enter" || e.key === " ") && e.target.closest(".fav-btn")) e.stopPropagation();
}, true);

// Клік по картці на сторінці «Favourites» відкриває кота
$("favourites-list").addEventListener("click", (e) => {
  const card = e.target.closest(".card");
  if (card) openCat(card.dataset.id, {
    reset: true
  });
});
$("favourites-list").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    const card = e.target.closest(".card");
    if (card) openCat(card.dataset.id, {
      reset: true
    });
  }
});

initBreederForms();
renderAuth();
loadBreeds();
loadBreederFilters();
loadCatFact();
showView("home");