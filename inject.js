const MAX_RETRIES = 100;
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
    const el = document.getElementById('trade')?.__vue_app__
        ? document.getElementById('trade')
        : [...document.querySelectorAll('[data-v-app], #trade, #app')].find((e) => e.__vue_app__);
    const provides = el?.__vue_app__?._context?.provides;
    if (provides?.static_?.knownStats && provides.store?.commit) {
        return { static_: provides.static_, store: provides.store };
    }
    return null;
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

// Function to wait for the `app` variable
function waitForApp() {
    try {
        const trade = findTradeApp();
        if (trade) {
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

                // Handle clear search form
                if (event.data.type === "CLEAR_SEARCH_FORM") {
                    store.commit("clearSearchForm");
                }

                // Handle stat filters
                if (event.data.type === "SET_STAT_FILTER_FROM_TEXT") {
                    const { humanText, min, max } = event.data;

                    // Remove (desecrated) and (fractured) modifiers. This
                    // treats them like explicit modifiers. This assumes that an
                    // explicit mod variant exists for these types of mods.
                    const cleanText = humanText.replace(/\s*\((desecrated|fractured)\)$/, '');

                    // Collect stat IDs for the base text and variants
                    const statIds = [];

                    // Add base stat if it exists
                    if (statsMap[cleanText]) {
                        statIds.push(...statsMap[cleanText]);
                    }

                    // Add variants if they exist
                    const variants = ['Local', 'Global', 'Jewel'];
                    for (const variant of variants) {
                        const variantText = `${cleanText} (${variant})`;
                        if (statsMap[variantText]) {
                            statIds.push(...statsMap[variantText]);
                        }
                    }

                    if (statIds.length === 0) {
                        if (DEBUG) console.log(`No matching stat ID found for "${cleanText}" or its variants.`);
                        return;
                    }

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
                    const { humanText, min, max } = event.data;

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

                    if (statIds.length === 0) {
                        return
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
                        return;
                    }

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
            setTimeout(waitForApp, 100);
        } else {
            console.error('[PoE2 Import] Could not find the trade site app (static data and store) after maximum retries.');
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
