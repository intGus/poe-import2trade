document.addEventListener("DOMContentLoaded", () => {
  const form = document.getElementById("statForm");
  const itemText = document.getElementById("itemText");
  const minBufferInput = document.getElementById("minBufferInput");
  const maxBufferInput = document.getElementById("maxBufferInput");
  const status = document.getElementById("status");
  const clearCheckbox = document.getElementById("clearCheckbox");
  const genericAttributesCheckbox = document.getElementById("genericAttributes");
  const genericElementalResistsCheckbox = document.getElementById("genericElementalResists");
  const includeImplicitsCheckbox = document.getElementById("includeImplicits");
  const includeRunesCheckbox = document.getElementById("includeRunes");
  const uniqueByNameCheckbox = document.getElementById("uniqueByName");

  // ui test
  const syncSliderWithInput = (rangeEl, numberEl) => {
    // Range to number
    rangeEl.addEventListener('input', () => {
      numberEl.value = rangeEl.value;
    });

    // Number to range
    numberEl.addEventListener('input', () => {
      rangeEl.value = numberEl.value;
    });
  };

  syncSliderWithInput(
    document.getElementById('minBufferRange'),
    document.getElementById('minBufferInput')
  );

  syncSliderWithInput(
    document.getElementById('maxBufferRange'),
    document.getElementById('maxBufferInput')
  );

  // end ui test

  // Status line, plus an optional list of mods the trade site didn't recognise.
  const showStatus = (text, kind, missing = []) => {
    status.textContent = text;
    status.className = `status ${kind}`;
    if (missing.length) {
      // Collapsed by default so the popup doesn't grow; click to see the mods.
      const details = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = `${missing.length} not found`;
      summary.title = "Mods the trade site didn't recognise. Click to see them.";
      const list = document.createElement("ul");
      missing.forEach((m) => {
        const li = document.createElement("li");
        li.textContent = m;
        list.appendChild(li);
      });
      details.append(summary, list);
      status.append(" · ", details);
    }
  };

  // Ctrl+Enter (Cmd+Enter on Mac) in the text box sets the filters.
  itemText.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      form.requestSubmit();
    }
  });

  // Load saved values from storage
  chrome.storage.local.get(["minBuffer", "maxBuffer", "genericAttributes", "genericElementalResists", "clearCheckbox", "includeImplicits", "includeRunes", "uniqueByName"], (result) => {
    minBufferInput.value = result.minBuffer || 0;
    document.getElementById('minBufferRange').value = result.minBuffer || 0
    maxBufferInput.value = result.maxBuffer || 0;
    document.getElementById('maxBufferRange').value = result.maxBuffer || 0
    genericAttributesCheckbox.checked = result.genericAttributes || false;
    genericElementalResistsCheckbox.checked = result.genericElementalResists || false;
    clearCheckbox.checked = result.clearCheckbox || false;
    includeImplicitsCheckbox.checked = result.includeImplicits || false;
    includeRunesCheckbox.checked = result.includeRunes || false;
    uniqueByNameCheckbox.checked = result.uniqueByName ?? true;
  });

  // Save form field changes to local storage
  const saveToLocalStorage = () => {
    chrome.storage.local.set({
      minBuffer: minBufferInput.value,
      maxBuffer: maxBufferInput.value,
      genericAttributes: genericAttributesCheckbox.checked,
      genericElementalResists: genericElementalResistsCheckbox.checked,
      clearCheckbox: clearCheckbox.checked,
      includeImplicits: includeImplicitsCheckbox.checked,
      includeRunes: includeRunesCheckbox.checked,
      uniqueByName: uniqueByNameCheckbox.checked
    });
  };

  minBufferInput.addEventListener("input", saveToLocalStorage);
  document.getElementById('minBufferRange').addEventListener("input", saveToLocalStorage)
  maxBufferInput.addEventListener("input", saveToLocalStorage);
  document.getElementById('maxBufferRange').addEventListener("input", saveToLocalStorage)
  genericAttributesCheckbox.addEventListener("change", saveToLocalStorage);
  genericElementalResistsCheckbox.addEventListener("change", saveToLocalStorage);
  clearCheckbox.addEventListener("change", saveToLocalStorage);
  includeImplicitsCheckbox.addEventListener("change", saveToLocalStorage);
  includeRunesCheckbox.addEventListener("change", saveToLocalStorage);
  uniqueByNameCheckbox.addEventListener("change", saveToLocalStorage);

  form.addEventListener("submit", (e) => {
    e.preventDefault();

    const fullText = itemText.value.trim();
    if (!fullText) {
      showStatus("Please paste the item text.", "error");
      return;
    }

    // Split the text into lines
    const lines = fullText.split(/\r?\n/);

    // The item class is sent as the game writes it ("Bows", "One Hand Swords");
    // inject.js matches it to the trade site's category name.
    // Extract the item class (always the first line)
    let itemClass = null;
    if (lines[0].startsWith("Item Class:")) {
      itemClass = lines[0].replace("Item Class:", "").trim();
    }

    // Header block (until the first separator): "Rarity: X", then the item name and base type.
    // For a unique, "Andvarius" + "Gold Ring" lets us search by name.
    const header = [];
    if (itemClass) {
      for (const line of lines.slice(1)) {
        if (/^[\s-]*$/.test(line)) break;
        header.push(line.trim());
      }
    }
    const rarity = (header.find((l) => l.startsWith("Rarity:")) || "").replace("Rarity:", "").trim();
    const names = header.filter((l) => !l.includes(":"));
    const uniqueItem = rarity === "Unique" && names.length >= 2 ? { name: names[0], type: names[1] } : null;

    // Status lines at the end of the item text; they aren't mods.
    const ITEM_FLAGS = /^(Fractured Item|Corrupted|Twice Corrupted|Mirrored|Unidentified|Unmodifiable|Split|Sanctified|Duplicated)$/i;

    // Mod lines, each tagged with the trade stat group it belongs to.
    // Simple format marks implicits/runes with a "(implicit)"/"(rune)" suffix; the advanced
    // text (what Ctrl+C gives since 1.0) puts implicits under "{ Implicit Modifier ... }" headers.
    const filteredLines = [];
    let inImplicitBlock = false;
    let inHeader = !!itemClass;
    lines.slice(1).forEach(line => {
      if (/^[\s-]*$/.test(line)) { inImplicitBlock = false; inHeader = false; return; }  // separator
      if (inHeader) return;
      if (ITEM_FLAGS.test(line.trim())) return;                         // "Fractured Item", "Corrupted", ...
      if (/^\{\s*Implicit Modifier/i.test(line)) { inImplicitBlock = true; return; }  // implicit header
      if (/^\{/.test(line)) { inImplicitBlock = false; return; }         // other mod headers
      if (line.includes(":")) return;                                   // metadata line

      const suffix = line.match(/\((rune|implicit|enchant)\)\s*$/i)?.[1]?.toLowerCase();
      const group = suffix || (inImplicitBlock ? "implicit" : "explicit");
      if (group === "enchant") return;
      if (group === "implicit" && !includeImplicitsCheckbox.checked) return;
      if (group === "rune" && !includeRunesCheckbox.checked) return;
      filteredLines.push({ line: line.replace(/\s*\((rune|implicit)\)\s*$/i, ""), group });
    });

    const nameOnly = uniqueItem && uniqueByNameCheckbox.checked;
    if (nameOnly) filteredLines.length = 0;

    if (filteredLines.length === 0 && !uniqueItem) {
      showStatus("No mods found in the text. Copy the item in game with Ctrl+C.", "error");
      return;
    }

    // Function to clean up brackets and remove "|"
    const cleanLine = (line) => {
      return line
        .replace(/\[[^\]|]+\|([^\]]+)\]/g, "$1")  // extract text after | in [x|y] brackets
        .replace(/[\[\]]/g, "")                     // remove remaining brackets
        .replace(/\(\d+\.?\d*-\d+\.?\d*\)/g, '');  // strip (min-max) roll annotations from advanced format
    };


    let parsedStats = filteredLines.map(({ line, group }) => {
      const cleanedLine = cleanLine(line).trim();
      const label = group === "explicit" ? cleanedLine : `${cleanedLine} (${group})`;
      return { label, group, ...parseLine(cleanedLine) };
    });

    function parseLine(cleanedLine) {

      // Handle ranges (e.g., "Adds 10 to 16 Physical Damage to Attacks")
      if (/(\d+)\s+to\s+(\d+)/.test(cleanedLine)) {
        const humanText = cleanedLine.replace(/(\d+)\s+to\s+(\d+)/g, "# to #");
        const matches = cleanedLine.match(/(\d+)\s+to\s+(\d+)/);
        const minVal = parseFloat(matches[1]);
        const maxVal = parseFloat(matches[2]);
        const min = Math.floor((minVal + maxVal) / 2);
        return { humanText, min };
      }

      // Handle single numbers with optional `%` at the start (e.g., "34% increased Projectile Speed")
      if (/^[+-]?\d+%?/.test(cleanedLine)) {
        const humanText = cleanedLine.replace(/^[+-]?(\d+(\.\d+)?)/g, "#").trim();
        const min = parseFloat(cleanedLine.match(/[+-]?\d*\.?\d+/)?.[0] || 0);
        return { humanText, min };
      }

      // Handle numbers anywhere in the line (e.g., "Gain 3 Mana per Enemy Killed")
      if (/\d+/.test(cleanedLine)) {
        const humanText = cleanedLine.replace(/[+-]?(\d+(\.\d+)?)/g, "#").trim();
        const min = parseFloat(cleanedLine.match(/[+-]?\d+/)?.[0] || 0);
        return { humanText, min };
      }

      // Carry over lines with no numeric values
      return { humanText: cleanedLine.trim(), min: null };
    }

    let attributes = {};
    if (genericAttributesCheckbox.checked) {
      // Use reduce() to split parsedStats into two buckets: attributes and
      // everything else.
      const [ attr, other ] = parsedStats.reduce(([attr, other], parsed) => {
        const text = parsed.humanText;
        if (parsed.group === "explicit" && (text.includes("Dexterity") || text.includes("Strength") || text.includes("Intelligence"))) {
          attr.push(parsed);
        } else {
          other.push(parsed);
        }
        return [attr, other];
      }, [[], []]);

      parsedStats = other;

      // Convert attributes to fixed string: ATTRIBUTES.
      const transformedAttr = attr.map(({ humanText, min}) => {
        const modifiedLine = humanText.replace(/Dexterity|Strength|Intelligence/g, "ATTRIBUTES");
        return { humanText: modifiedLine, min };
      })
      // Dedupe the array, summing the min values.
      .reduce((dict, { humanText, min }) => {
        if (dict[humanText]) {
          dict[humanText].min += min; // Sum the min values
        } else {
          dict[humanText] = { humanText, min };
        }
        return dict;
      }, {});

      attributes = transformedAttr;
    }

    let elementalResists = {};
    if (genericElementalResistsCheckbox.checked) {
      // Use reduce() to split parsedStats into two buckets: elem resist and
      // everything else.
      const [resist, other] = parsedStats.reduce(([resist, other], parsed) => {
        const text = parsed.humanText;
        if (parsed.group === "explicit" && (text.includes("Lightning Resistance") || text.includes("Cold Resistance") || text.includes("Fire Resistance"))) {
          resist.push(parsed);
        } else {
          other.push(parsed);
        }
        return [resist, other];
      }, [[], []]);

      parsedStats = other;

      const transformedResist = resist.map(({ humanText, min }) => {
          const modifiedLine = humanText.replace(/Lightning|Cold|Fire/g, "ELEMENTAL_RESIST");
          return { humanText: modifiedLine, min };
        })
        .reduce((dict, { humanText, min }) => {
          if (dict[humanText]) {
            dict[humanText].min += min; // Sum the min values
          } else {
            dict[humanText] = { humanText, min };
          }
          return dict;
        }, {});

      elementalResists = transformedResist;
    }

    // Adjust min and max values based on min and max buffer value if available
    const minBufferValue = parseFloat(minBufferInput.value) || 0;
    const maxBufferValue = parseFloat(maxBufferInput.value) || 0;
    
    const minMultiplier = 1 - minBufferValue * 0.01;
    const maxMultiplier = 1 + maxBufferValue * 0.01;
    
    const adjustValue = (value, multiplier) => {
      const adjusted = value * multiplier;
      return Number.isInteger(value) ? Math.round(adjusted) : parseFloat(adjusted.toFixed(2));
    };

    // if max buffer is not provided, max is null so it won't be set on filter
    
    parsedStats = parsedStats.map(stat => {
      if (stat.min !== null) {
        return {
          ...stat,
          min: adjustValue(stat.min, minMultiplier),
          max: maxBufferValue > 0 ? adjustValue(stat.min, maxMultiplier) : null,
        };
      }
      return { ...stat, max: null };
    });
    
    Object.keys(attributes).forEach(key => {
      const originalMin = attributes[key].min;
      attributes[key].min = adjustValue(originalMin, minMultiplier);
      attributes[key].max = maxBufferValue > 0 ? adjustValue(originalMin, maxMultiplier) : null;
    });
    
    Object.keys(elementalResists).forEach(key => {
      const originalMin = elementalResists[key].min;
      elementalResists[key].min = adjustValue(originalMin, minMultiplier);
      elementalResists[key].max = maxBufferValue > 0 ? adjustValue(originalMin, maxMultiplier) : null;
    });
    

    // Send everything to the trade page, then show what the page could match.
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs[0];
      // tab.url is only visible on sites in host_permissions, i.e. the trade sites.
      if (!tab || !/^https:\/\/([a-z0-9-]+\.)?pathofexile2?\.com\/trade/i.test(tab.url || "")) {
        showStatus("Open the PoE2 trade site first (pathofexile.com/trade2 or pathofexile2.com/trade).", "error");
        return;
      }

      const payload = {
        parsedStats,
        groups: [
          ...Object.entries(attributes).map(([humanText, { min, max }]) => ({ humanText, min, max, label: "Attributes (sum)" })),
          ...Object.entries(elementalResists).map(([humanText, { min, max }]) => ({ humanText, min, max, label: "Elemental resistances (sum)" })),
        ],
        itemClass,
        uniqueItem,
        clear: clearCheckbox.checked,
      };

      chrome.scripting.executeScript(
        {
          target: { tabId: tab.id },
          // Runs in the page. inject.js answers each request with POE_IMPORT_RESULT and
          // confirms the end with POE_IMPORT_DONE, so the popup can list what didn't match.
          func: (payload) => new Promise((resolve) => {
            const id = Math.random().toString(36).slice(2);
            const results = [];
            // answered: the page script replied at all; ready: it found the trade app.
            const finish = (answered, ready = false, page = null) => {
              window.removeEventListener("message", onMessage);
              clearTimeout(timer);
              resolve({ answered, ready, page, results });
            };
            const onMessage = (event) => {
              if (event.source !== window || !event.data || event.data.id !== id) return;
              if (event.data.type === "POE_IMPORT_RESULT") results.push(event.data);
              if (event.data.type === "POE_IMPORT_DONE") finish(true, event.data.ready !== false, event.data.page);
            };
            window.addEventListener("message", onMessage);
            const timer = setTimeout(() => finish(false), 3000);
            const post = (message) => window.postMessage({ ...message, id }, "*");

            if (payload.clear) post({ type: "CLEAR_SEARCH_FORM" });
            if (payload.uniqueItem) post({ type: "SET_ITEM_NAME", name: payload.uniqueItem.name, baseType: payload.uniqueItem.type });
            payload.parsedStats.forEach(({ humanText, label, group, min, max }) =>
              post({ type: "SET_STAT_FILTER_FROM_TEXT", humanText, label, group, min, max }));
            payload.groups.forEach(({ humanText, label, min, max }) =>
              post({ type: "SET_EXPANDED_STAT_FILTER", humanText, label, min, max }));
            if (payload.itemClass) post({ type: "SET_ITEM_CLASS_FILTER", itemClass: payload.itemClass });
            post({ type: "POE_IMPORT_DONE_REQUEST" });
          }),
          args: [payload],
        },
        (injection) => {
          if (chrome.runtime.lastError || !injection?.[0]) {
            showStatus("Couldn't reach the trade page. Reload it and try again.", "error");
            return;
          }
          const { answered, ready, page, results } = injection[0].result || {};
          if (!answered) {
            showStatus("The extension isn't running on this tab yet. Reload the trade page and try again.", "error");
            return;
          }
          if (!ready) {
            console.warn("[PoE2 Import] Trade app not found:", page);
            showStatus("Couldn't find the trade search on this page. If it has finished loading, the site may have changed (details in the page console).", "error");
            return;
          }
          const stats = results.filter((r) => r.kind === "stat");
          const matched = stats.filter((r) => r.ok).length;
          // Lines without a number that don't match are usually flavour text, so don't list them.
          const missing = stats.filter((r) => !r.ok && /\d/.test(r.label)).map((r) => r.label);
          const cls = results.find((r) => r.kind === "class");
          const named = results.find((r) => r.kind === "name");
          let text = named?.ok && matched === 0
            ? `Searching for ${named.label}`
            : `Set ${matched} stat filter${matched === 1 ? "" : "s"}`;
          if (named && !(named.ok && matched === 0)) text += named.ok ? ` · ${named.label}` : ` · couldn't set the name`;
          if (cls) text += cls.ok ? ` · ${cls.label}` : ` · category "${cls.label}" not found`;
          showStatus(missing.length ? text : text + ".", missing.length || (cls && !cls.ok) ? "warn" : "ok", missing);
        }
      );
    });
  });
});
