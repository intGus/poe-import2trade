const MAX_RETRIES = 220; // 100 x 0.1 s, then 120 x 1 s
let retryCount = 0;
const DEBUG = false;

// The trade site was Vue 2 and exposed itself as `window.app` ($data.static_, $store).
// Since the 1.0 site update (Dec 2026) it is Vue 3: `window.app` is just the #app element,
// and the same static data and Vuex store are provided by the Vue app mounted on #trade.
function findTradeApp() {
    const legacy = window.app;
    if (legacy?.$data?.static_ && legacy.$store) {
        return { static_: legacy.$data.static_, store: legacy.$store };
    }
    const unref = (v) => (v && typeof v === 'object' && '__v_isRef' in v ? v.value : v);
    // Check the usual mount points first, then any element that has a Vue app.
    const candidates = [
        document.getElementById('trade'),
        document.getElementById('app'),
        ...document.querySelectorAll('[data-v-app]'),
    ].filter(Boolean);
    let found = candidates.find((e) => e.__vue_app__);
    const apps = found ? [found] : [...document.querySelectorAll('body *')].filter((e) => e.__vue_app__);
    for (const el of apps) {
        const app = el.__vue_app__;
        const provides = app?._context?.provides || {};
        const store = unref(provides.store) || app?.config?.globalProperties?.$store;
        if (!store?.commit) continue;
        const static_ = unref(provides.static_);
        if (static_?.knownStats) return { static_, store };
        // pathofexile2.com/trade has the store but doesn't expose the stat and category
        // lists, so they're downloaded from the site's API instead (see loadStaticFromApi).
        return { static_: staticFromApi, store };
    }
    return null;
}

// Stat and category lists from the trade API, for pages that don't expose them.
// pathofexile2.com serves them at /api/trade/data/, pathofexile.com at /api/trade2/data/.
let staticFromApi = null;
let staticLoading = false;
let staticError = null;
async function loadStaticFromApi() {
    for (const base of ['/api/trade/data/', '/api/trade2/data/']) {
        try {
            const get = async (what) => {
                const res = await fetch(location.origin + base + what, { credentials: 'include' });
                const json = await res.json();
                if (!Array.isArray(json?.result)) throw new Error('no result');
                return json.result;
            };
            const [knownStats, propertyFilters] = await Promise.all([get('stats'), get('filters')]);
            return { knownStats, propertyFilters };
        } catch (e) {
            if (DEBUG) console.log(`[PoE2 Import] ${base} didn't work:`, e);
        }
    }
    throw new Error('Could not load stats/filters from the trade API');
}

// What the page looks like when the trade app can't be found, for the console and popup.
function describePage() {
    const apps = [...document.querySelectorAll('body, body *')].filter((e) => e.__vue_app__);
    return {
        url: location.href,
        storeFound: !!findTradeApp(),
        apiData: staticFromApi ? 'loaded' : staticLoading ? 'loading' : staticError || 'not tried',
        windowAppIsVue2: !!window.app?.$data,
        vueApps: apps.map((e) => ({
            el: e.tagName + (e.id ? '#' + e.id : ''),
            provides: Reflect.ownKeys(e.__vue_app__._context?.provides || {}).map(String),
        })),
    };
}

// Warn once if the site renamed a store mutation this extension relies on.
function checkMutations(store) {
    const used = ['clearSearchForm', 'pushStatGroup', 'setStatGroupValue', 'setStatFilter', 'setPropertyFilter'];
    const have = Object.keys(store._mutations || {});
    const missing = used.filter((m) => !have.includes(m));
    if (missing.length) {
        console.warn('[PoE2 Import] Trade site store is missing mutations:', missing, 'Available:', have);
    }
}

// Stat IDs for a mod text in a stat group (explicit by default), including its
// (Local)/(Global)/(Jewel) variants.
function collectStatIds(text, group = 'explicit') {
    const map = (group === 'explicit' ? window.statsMap : window.statsMaps?.[group]) || {};
    const ids = [...(map[text] || [])];
    for (const variant of ['Local', 'Global', 'Jewel']) {
        ids.push(...(map[`${text} (${variant})`] || []));
    }
    return ids;
}

// Until the trade app is found, still answer the popup so it can explain what's wrong.
let appReady = false;
window.addEventListener("message", (event) => {
    if (event.source !== window || appReady) return;
    if (event.data?.type === "POE_IMPORT_DONE_REQUEST") {
        window.postMessage({ type: "POE_IMPORT_DONE", id: event.data.id, ready: false, page: describePage() }, "*");
    }
});

// Function to wait for the `app` variable
function waitForApp() {
    try {
        const trade = findTradeApp();
        if (trade && !trade.static_) {
            // Store found, lists not exposed: download them once, then set up.
            if (!staticLoading && !staticError) {
                staticLoading = true;
                loadStaticFromApi()
                    .then((data) => { staticFromApi = data; staticLoading = false; waitForApp(); })
                    .catch((e) => { staticLoading = false; staticError = e.message; console.error('[PoE2 Import]', e.message); });
            }
            return;
        }
        if (trade) {
            appReady = true;
            const staticData = trade.static_;
            const store = trade.store;
            checkMutations(store);

            // Get the stats
            const knownStatsArray = staticData.knownStats || [];
            const knownStats = knownStatsArray.find(stat => stat.id === "explicit");

            if (!knownStats) {
                console.error("Error: Could not find 'explicit' stats in knownStats.");
                return;
            }

            // Build the stats map
            const statsMap = knownStats.entries.reduce((map, stat) => {
                if (map[stat.text]) {
                    map[stat.text].push(stat.id);
                } else {
                    map[stat.text] = [stat.id];
                }

                return map;
            }, {});

            if (DEBUG) console.log("Stats map built:", statsMap);
            window.statsMap = statsMap;

            // Text -> IDs for the other stat groups too (implicit, rune, ...), used when the
            // popup includes implicit or rune mods.
            window.statsMaps = {};
            knownStatsArray.forEach((groupStats) => {
                window.statsMaps[groupStats.id] = groupStats.entries.reduce((map, stat) => {
                    (map[stat.text] = map[stat.text] || []).push(stat.id);
                    return map;
                }, {});
            });

            // Get the item category

            const propertyFilters = staticData.propertyFilters || [];
            const itemClassFilter = propertyFilters.find(filter => filter.id === 'type_filters')?.filters;

            if (!itemClassFilter) {
                console.error("Error: Could not find item class filter.");
                return;
            }

            const itemClassOptions = itemClassFilter[0].option?.options || [];
            const itemClassMap = itemClassOptions.reduce((map, entry) => {
                map[entry.text] = [entry.id];
                return map;
            }, {});

            if (DEBUG) console.log("Item Class Map Built:", itemClassMap);
            window.itemClassMap = itemClassMap;

            // Add event listener for stat lookups and filter setting
            window.addEventListener("message", (event) => {
                if (event.source !== window) return; // Only accept messages from the same page

                // Tell the popup whether each request matched something on the trade site.
                const reply = (extra) => window.postMessage({ type: "POE_IMPORT_RESULT", id: event.data.id, ...extra }, "*");

                // The popup sends this last; answering it confirms the page handled everything.
                if (event.data.type === "POE_IMPORT_DONE_REQUEST") {
                    window.postMessage({ type: "POE_IMPORT_DONE", id: event.data.id, ready: true }, "*");
                    return;
                }

                // Handle unique items: search by name and base type, like picking it in the search bar
                if (event.data.type === "SET_ITEM_NAME") {
                    const { name, baseType: type } = event.data;
                    try {
                        store.commit("setItem", { name, type });
                        reply({ kind: "name", label: `${name} ${type}`, ok: true });
                    } catch (e) {
                        console.warn("[PoE2 Import] Could not set the item name:", e);
                        reply({ kind: "name", label: `${name} ${type}`, ok: false });
                    }
                    return;
                }

                // Handle clear search form
                if (event.data.type === "CLEAR_SEARCH_FORM") {
                    store.commit("clearSearchForm");
                }

                // Handle stat filters
                if (event.data.type === "SET_STAT_FILTER_FROM_TEXT") {
                    const { humanText, label } = event.data;
                    const group = event.data.group || "explicit";
                    let { min, max } = event.data;

                    // Remove (desecrated) and (fractured) modifiers. This
                    // treats them like explicit modifiers. This assumes that an
                    // explicit mod variant exists for these types of mods.
                    const cleanText = humanText.replace(/\s*\((desecrated|fractured)\)$/, '');

                    let statIds = collectStatIds(cleanText, group);

                    // The trade site lists most "reduced"/"less" mods as "increased"/"more" with a
                    // negative value (e.g. 15% reduced Attribute Requirements = -15% increased).
                    if (statIds.length === 0 && /\b(reduced|less)\b/.test(cleanText)) {
                        const flipped = cleanText.replace(/\breduced\b/, "increased").replace(/\bless\b/, "more");
                        statIds = collectStatIds(flipped, group);
                        if (statIds.length) {
                            [min, max] = [max != null ? -max : null, min != null ? -min : null];
                        }
                    }

                    if (statIds.length === 0) {
                        if (DEBUG) console.log(`No matching stat ID found for "${cleanText}" or its variants.`);
                        reply({ kind: "stat", label, ok: false });
                        return;
                    }
                    reply({ kind: "stat", label, ok: true });

                    if (statIds.length > 1) {
                        if (DEBUG) console.log(`Duplicate stat IDs found for "${humanText}":`, statIds);

                        const currentStats = store.state.persistent.stats;
                        const newGroupIndex = currentStats.length;

                        store.commit("pushStatGroup", {
                            filters: statIds.map((id) => ({
                                id,
                                value: { min, max },
                            })),
                            type: "count",
                        });

                        store.commit("setStatGroupValue", {
                            group: newGroupIndex,
                            value: { min: 1 },
                        });

                        if (DEBUG) console.log(`New 'count' group added for "${humanText}" at index ${newGroupIndex}:`, statIds);
                    } else {
                        const statId = statIds[0];
                        if (store) {
                            store.commit("setStatFilter", {
                                group: 0,
                                value: { id: statId, value: { min, max } },
                            });

                            if (DEBUG) console.log(`Stat filter set for ${statId} (Text: "${humanText}"): Min: ${min}, Max: ${max}`);
                        }
                    }
                }

                // Handle attribute and elemental resist filter
                if (event.data.type === "SET_EXPANDED_STAT_FILTER") {
                    const { humanText, label, min, max } = event.data;

                    const statIds = [];
                    ["Dexterity", "Intelligence", "Strength"].forEach(attr => {
                        const expandedText = humanText.replace("ATTRIBUTES", attr);
                        if (statsMap[expandedText]) {
                            statIds.push(...statsMap[expandedText]);
                        }
                    });
                    ["Lightning", "Cold", "Fire"].forEach(element => {
                        const expandedText = humanText.replace("ELEMENTAL_RESIST", element);
                        if (statsMap[expandedText]) {
                            statIds.push(...statsMap[expandedText]);
                        }
                    });

                    reply({ kind: "stat", label, ok: statIds.length > 0 });
                    if (statIds.length === 0) {
                        return;
                    }

                    const currentStats = store.state.persistent.stats;
                    const newGroupIndex = currentStats.length;

                    store.commit("pushStatGroup", {
                        filters: statIds.map((id) => ({
                            id,
                        })),
                        type: "weight",
                    });

                    store.commit("setStatGroupValue", {
                        group: newGroupIndex,
                        value: { min, max },
                    });
                }

                // Handle item class
                if (event.data.type === "SET_ITEM_CLASS_FILTER") {
                    const { itemClass } = event.data;
                    const id = resolveItemClass(itemClass);
                    if (!id) {
                        if (DEBUG) console.log(`No item class found for "${itemClass}".`);
                        reply({ kind: "class", label: itemClass, ok: false });
                        return;
                    }
                    const categoryName = Object.keys(window.itemClassMap).find((k) => window.itemClassMap[k] === id);
                    reply({ kind: "class", label: categoryName || itemClass, ok: true });

                    store.commit("setPropertyFilter", {
                        group: "type_filters",
                        index: "category",
                        value: { option: id[0] },
                    });

                    if (DEBUG) console.log(`Item class set: "${itemClass}" → ID: ${id}`);
                }
            });

            if (DEBUG) console.log('Event listener for "SET_STAT_FILTER_FROM_TEXT" added.');
        } else if (retryCount < MAX_RETRIES) {
            retryCount++;
            setTimeout(waitForApp, retryCount < 100 ? 100 : 1000);
        } else {
            console.error('[PoE2 Import] Could not find the trade site app (static data and store).', describePage());
        }
    } catch (error) {
        console.error('Error accessing `app` variable:', error);
    }
}

// The game copies the item class in plural ("Bows", "One Hand Swords", "Staves", "Foci"),
// while the trade site's category names have changed between plural and singular over time
// (1.0 uses "Bow", "One-Handed Sword", "Staff", "Focus"). Try the common spellings against the
// categories the site actually offers instead of hardcoding one list.
function resolveItemClass(raw) {
    const map = window.itemClassMap || {};
    const norm = (s) => s.toLowerCase().replace(/[^a-z]/g, '');
    const byNorm = {};
    Object.keys(map).forEach((k) => { byNorm[norm(k)] = map[k]; });

    const forms = [];
    const hand = raw.replace(/^(One|Two) Hand /, '$1-Handed ');
    [raw, hand].forEach((f) => {
        forms.push(
            f,
            f.replace(/ves$/, 'ff'),  // Staves -> Staff, Quarterstaves -> Quarterstaff
            f.replace(/ves$/, 'f'),
            f.replace(/i$/, 'us'),    // Foci -> Focus
            f.replace(/s$/, ''),      // Bows -> Bow, Body Armours -> Body Armour
            f.replace(/es$/, ''),
        );
    });
    forms.slice().forEach((f) => forms.push(`Any ${f}`)); // Jewels -> Any Jewel

    for (const f of forms) {
        const id = byNorm[norm(f)];
        if (id) return id;
    }
    return null;
}

// Start waiting for the `app` variable
setTimeout(waitForApp, 200);
