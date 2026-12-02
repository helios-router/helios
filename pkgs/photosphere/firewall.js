/* Firewall navigation and policy editor. The backend advertises policy support. */
let firewallPolicy = false;
let firewallDemo = false;

const firewallDeviceLink = mac => `#firewall/device/${encodeURIComponent(mac)}`;
const firewallSections = {
  rules: "Rules", forwarding: "UPnP & Port Forwarding", filtering: "Filtering",
};
const firewallSectionAvailable = id => firewallPolicy || id !== "rules";
function currentFirewallSection() {
  const route = location.hash.split("/")[1];
  return Object.hasOwn(firewallSections, route) && firewallSectionAvailable(route) ? route : firewallPolicy ? "rules" : "forwarding";
}
function firewallSectionLinks(advanced) {
  return Object.entries(firewallSections)
    .filter(([id]) => firewallSectionAvailable(id) && (advanced || id !== "filtering"));
}

function viewFirewall(root) {
  const [, , deviceId] = location.hash.slice(1).split("/");
  const advanced = advancedOn();
  const section = currentFirewallSection();
  const host = h("div", { class: "grid" });
  root.append(host);

  if (!advanced && section === "filtering") {
    host.append(card(firewallSections[section], null,
      h("button", { class: "btn btn-primary", onclick: () => changeAdvancedMode(true) }, "Show advanced settings")));
    return;
  }
  if (section === "filtering") { viewFiltering(host); return; }
  if (section === "forwarding") { viewUpnp(host, advanced); return; }

  const policy = h("div", { class: "grid firewall-policy" }, h("div", { class: "loading" }, "Loading firewall policy…"));
  if (firewallDemo) host.append(h("div", { class: "alert alert-warn small" }, "Demo policy · Changes apply to sample data."));
  host.append(policy);
  api("firewall-policy").then(data => firewallPolicyEditor(policy, data, advanced, deviceId))
    .catch(error => policy.replaceChildren(h("div", { class: "alert alert-bad" }, error.message)));
}

const firewallProtocols = [["tcp", "TCP"], ["udp", "UDP"], ["both", "TCP & UDP"]];
const firewallAction = action => action === "allow" ? "Allow" : "Block";
const firewallEntries = entries => entries.map(({ proto, ports }) => `${ports}/${proto === "both" ? "tcp+udp" : proto}`).join(", ");
const firewallFingerprint = value => JSON.stringify(value, (_, item) =>
  item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
    : item);
const firewallButton = (label, onclick, attrs = {}) =>
  h("button", { type: "button", class: "btn btn-secondary btn-sm", onclick, ...attrs }, label);
let firewallFieldNumber = 0;
function firewallField(title, input) {
  const id = `firewall-field-${++firewallFieldNumber}`;
  input.id = id;
  return h("div", { class: "firewall-field" }, h("label", { for: id }, title), input);
}

function firewallSelect(options, value, onchange) {
  const select = h("select", { onchange }, options.map(([id, label]) => h("option", { value: id }, label)));
  select.value = value;
  return select;
}

function firewallEntry(entry = { proto: "tcp", ports: "" }) {
  const protocol = firewallSelect(firewallProtocols, entry.proto);
  const ports = h("input", { type: "text", value: entry.ports, placeholder: "443 or 8000-8100", required: true, inputmode: "text" });
  return {
    fields: [firewallField("Protocol", protocol), firewallField("Port or range", ports)],
    value() {
      const range = /^(\d{1,5})(?:\s*-\s*(\d{1,5}))?$/.exec(ports.value.trim());
      const first = range ? Number(range[1]) : 0;
      const last = range?.[2] ? Number(range[2]) : first;
      if (first < 1 || last > 65535 || first > last) throw new Error("Enter a port from 1 to 65535 or an ascending port range.");
      return { proto: protocol.value, ports: first === last ? String(first) : `${first}-${last}` };
    },
  };
}

function firewallPolicyEditor(root, data, advanced, encodedDevice) {
  const deviceId = data.devices.find(d => encodeURIComponent(d.mac) === encodedDevice)?.mac || "";
  const focus = data.devices.find(d => d.mac === deviceId);
  const endpointChoices = () => [
    ["any:", "Any LAN"],
    ...data.devices.map(d => [`device:${d.mac}`, `${d.name} (${data.networks.find(n => n.name === d.vlan)?.label || d.vlan})`]),
    ...data.networks.map(n => [`network:${n.name}`, n.label]),
    ...data.groups.map(g => [`group:${g.id}`, g.name]),
  ];
  const endpointValue = key => {
    const colon = key.indexOf(":");
    const id = key.slice(colon + 1);
    return { type: key.slice(0, colon), ids: id ? [id] : [] };
  };
  const endpointLabel = endpoint => {
    const labels = new Map([...endpointChoices(), ["wan:", "WAN"]]);
    return (endpoint.ids.length ? endpoint.ids : [""])
      .map(id => labels.get(`${endpoint.type}:${id}`) || "Unavailable").join(", ");
  };
  function ruleEndpoint(label, current, quick) {
    const destination = label === "Destination";
    if (quick) {
      const select = firewallSelect([["", `Pick a ${label.toLowerCase()}…`], ...endpointChoices(), ...(destination ? [["wan:", "WAN"]] : [])],
        current ? `${current.type}:${current.ids[0] || ""}` : "");
      return { field: firewallField(label, select), input: select, value: () => select.value ? endpointValue(select.value) : null };
    }
    const kinds = [["", "Pick a selector…"], ["any", "Any LAN"], ["device", "Devices"], ["network", "Networks"], ["group", "Groups"]];
    if (destination) kinds.push(["wan", "WAN"]);
    const type = firewallSelect(kinds, current?.type || "");
    const ids = h("select", { multiple: true, size: 4 });
    const members = firewallField(`${label} members`, ids);
    const field = h("div", { class: "firewall-field" }, firewallField(label, type), members);
    const load = (selected = []) => {
      const prefix = type.value + ":";
      const choices = endpointChoices().filter(([key]) => key.startsWith(prefix) && key !== prefix);
      ids.replaceChildren(...choices.map(([key, text]) => {
        const value = key.slice(prefix.length);
        return h("option", { value, selected: selected.includes(value) }, text);
      }));
      members.hidden = !["device", "network", "group"].includes(type.value);
    };
    type.addEventListener("change", () => load());
    load(current?.ids);
    return { field, input: type, value: () => {
      const selected = [...ids.selectedOptions].map(option => option.value);
      return type.value && (members.hidden || selected.length)
        ? { type: type.value, ids: selected }
        : null;
    } };
  }
  const serviceLabel = service => {
    if (service.type === "any") return "Any service";
    if (service.type === "custom") return firewallEntries(service.entries);
    return data.services.find(s => s.id === service.serviceId)?.name || "Unavailable service";
  };
  const change = async (operation, body, message) => {
    const result = await api("firewall-policy-set", JSON.stringify({ operation, revision: data.revision, ...body }));
    data = result.policy;
    refreshPending();
    toast(message);
    return result.id;
  };
  const action = async (operation, body, message) => {
    try { await change(operation, body, message); draw(); }
    catch (error) { toast(error.message, true); }
  };
  const previewMigration = async () => {
    try {
      const migration = await api("firewall-media-migration");
      const services = new Map([...data.services, ...migration.services].map(service => [service.id, service.name]));
      const error = h("div", { class: "alert alert-bad", role: "alert", hidden: true });
      modal({ title: "Migrate legacy media access", wide: true,
        body: [error, h("p", {}, "These rules preserve the media access configured today. Future media servers use explicit rules. Existing casting assignments stay in place."),
          migration.rules.length ? h("ul", { class: "list" }, migration.rules.map(rule => h("li", {},
            `${endpointLabel(rule.source)} → ${endpointLabel(rule.destination)} · ${services.get(rule.service.serviceId)}`)))
            : h("p", {}, "There are no legacy media grants to carry forward.")],
        foot: close => [
          firewallButton("Stage migration", async event => {
            const button = event.currentTarget;
            button.disabled = true;
            try {
              await api("firewall-media-migration", "--revision", migration.revision);
              close(); refreshPending(); rerender();
              toast("Media migration staged");
            } catch (e) {
              error.textContent = e.message; error.hidden = false; button.disabled = false;
            }
          }, { class: "btn btn-primary" }),
          firewallButton("Cancel", close),
        ] });
    } catch (error) { toast(error.message, true); }
  };
  const entryList = values => {
    const rows = h("div", { class: "grid" });
    const entries = [];
    const updateRemove = () => entries.forEach(entry => { entry.remove.disabled = entries.length === 1; });
    const add = value => {
      const entry = firewallEntry(value);
      const remove = firewallButton("Remove entry", () => {
        rows.removeChild(row);
        entries.splice(entries.indexOf(entry), 1);
        updateRemove();
      });
      const row = h("div", { class: "firewall-entry" }, entry.fields, remove);
      entry.remove = remove;
      entries.push(entry);
      rows.append(row);
      updateRemove();
    };
    (values || [undefined]).forEach(add);
    return { fields: h("div", { class: "grid" }, rows, h("div", {}, firewallButton("Add port entry", () => add()))),
      value: () => entries.map(entry => entry.value()) };
  };
  const editService = (service, saved) => {
    const name = h("input", { type: "text", value: service?.name || "", required: true, maxlength: 100 });
    const entries = entryList(service?.entries);
    const error = h("div", { class: "alert alert-bad", role: "alert", hidden: true });
    modal({ title: service ? "Edit service" : "New custom service",
      body: h("div", { class: "grid" }, error, firewallField("Service name", name), entries.fields),
      foot: close => [
        firewallButton("Save service", async event => {
          const button = event.currentTarget;
          button.disabled = true;
          try {
            if (!name.value.trim()) throw new Error("Enter a service name.");
            const fields = { name: name.value.trim(), entries: entries.value() };
            if (service) fields.id = service.id;
            const id = await change("save-service", { service: fields }, "Service staged");
            close();
            saved(id);
          } catch (e) {
            error.textContent = e.message;
            error.hidden = false;
            button.disabled = false;
          }
        }, { class: "btn btn-primary" }),
        firewallButton("Cancel", close),
      ],
    });
    name.focus();
  };

  function ruleFields(rule, quick) {
    const name = h("input", { type: "text", value: rule?.name || "", maxlength: 100 });
    const source = ruleEndpoint("Source", rule?.source || (focus ? { type: "device", ids: [focus.mac] } : null), quick);
    const destination = ruleEndpoint("Destination", rule?.destination, quick);
    const decision = firewallSelect([["allow", "Allow"], ["block", "Block"]], rule?.action || "allow");
    const inline = quick ? firewallEntry() : entryList(rule?.service?.entries);
    const inlineFields = quick ? h("div", { class: "firewall-entry" }, inline.fields) : inline.fields;
    const serviceOptions = () => [["", "Pick a service…"], ["any", "Any service"], ["custom", "Custom port or range"],
      ...data.services.map(s => [s.id, `${s.name} (${firewallEntries(s.entries)})`])];
    const service = firewallSelect(serviceOptions(), rule?.service?.serviceId || rule?.service?.type || "");
    const enabled = h("input", { type: "checkbox", checked: rule?.enabled ?? true });
    const log = h("input", { type: "checkbox", checked: rule?.log ?? false });
    const preview = h("p", { class: "muted small", "aria-live": "polite" });
    const direction = (from, to) => `${firewallAction(decision.value)} ${endpointLabel(from)} → ${endpointLabel(to)}`;
    const update = () => {
      inlineFields.hidden = service.value !== "custom";
      const from = source.value(), to = destination.value();
      if (!from || !to) {
        preview.textContent = quick ? `New rules go at position ${data.rules.length + 1}. First match wins.` : "";
        return;
      }
      const covers = (previous, selected) => (previous.type === selected.type && selected.ids.every(id => previous.ids.includes(id)))
        || (previous.type === "any" && selected.type !== "wan");
      const earlier = quick && data.rules.find(other => other.enabled &&
        covers(other.source, from) && covers(other.destination, to) &&
        (other.service.type === "any" || other.service.serviceId === service.value));
      preview.textContent = quick
        ? `${direction(from, to)} · Position ${data.rules.length + 1}${earlier ? ` · Matched first by “${earlier.name}”` : " · First match wins"}`
        : direction(from, to);
    };
    [source.field, destination.field, decision, service].forEach(input => input.addEventListener("change", update));
    update();
    const newService = firewallButton("+ New custom service", () => editService(null, id => {
      service.replaceChildren(...serviceOptions().map(([key, label]) => h("option", { value: key }, label)));
      service.value = id;
      update();
      service.focus();
    }));
    const form = h("div", { class: "grid" },
      quick ? null : firewallField("Rule name", name),
      h("div", { class: "firewall-rule-fields" }, source.field, firewallField("Action", decision), destination.field, firewallField("Service", service)),
      inlineFields,
      quick ? null : h("div", { class: "firewall-checks" }, h("label", {}, enabled, " Enabled"), h("label", {}, log, " Log matches")),
      h("div", { class: "firewall-form-foot" }, preview, newService));
    return { form, source: source.input, value() {
      const from = source.value(), to = destination.value();
      if (!from || !to) throw new Error("Choose a source and destination.");
      const type = service.value;
      if (!type) throw new Error("Choose a service.");
      return {
        ...(rule?.id ? { id: rule.id } : {}),
        name: name.value.trim() || direction(from, to).slice(0, 100),
        enabled: enabled.checked, log: log.checked, action: decision.value,
        source: from, destination: to,
        service: type === "any" ? { type } : type === "custom" ? { type, entries: quick ? [inline.value()] : inline.value() } :
          { type: "serviceObject", serviceId: type },
      };
    } };
  }

  function saveRule(label, fields, error, saved) {
    return firewallButton(label, async event => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        await change("save-rule", { rule: fields.value() }, "Rule staged");
        saved?.();
        draw();
      } catch (e) {
        error.textContent = e.message;
        error.hidden = false;
        button.disabled = false;
      }
    }, { class: "btn btn-primary" });
  }

  function quickRule() {
    const fields = ruleFields(null, true);
    const error = h("div", { class: "alert alert-bad", role: "alert", hidden: true });
    return card("Quick Access Rule", null, fields.form, error, h("div", { class: "card-actions" }, saveRule("Add rule", fields, error)));
  }

  function editRule(rule) {
    const fields = ruleFields(rule, false);
    const error = h("div", { class: "alert alert-bad", role: "alert", hidden: true });
    modal({ title: rule?.id ? "Edit firewall rule" : "New firewall rule", wide: true, body: [error, fields.form],
      foot: close => [saveRule("Save rule", fields, error, close), firewallButton("Cancel", close)] });
    fields.source.focus();
  }

  function describesDevice(endpoint, device) {
    switch (endpoint.type) {
    case "any": return true;
    case "device": return endpoint.ids.includes(device.mac);
    case "network": return endpoint.ids.includes(device.vlan);
    case "group": return (device.groups || []).some(group => endpoint.ids.includes(group));
    default: return false;
    }
  }

  function matchesFocus(rule) {
    return !focus || describesDevice(rule.source, focus) || describesDevice(rule.destination, focus);
  }

  function rulePending(rule, index) {
    const applied = data.appliedRules.find(r => r.id === rule.id);
    const serviceId = rule.service.serviceId;
    return firewallFingerprint(applied) !== firewallFingerprint(rule) || data.appliedRules.indexOf(applied) !== index ||
      (serviceId && firewallFingerprint(data.services.find(s => s.id === serviceId)) !==
        firewallFingerprint(data.appliedServices.find(s => s.id === serviceId)));
  }

  function basicRules() {
    const rules = data.rules.map((rule, index) => !matchesFocus(rule) ? null : h("li", {},
      h("div", {}, h("strong", {}, rule.name),
        h("div", { class: "muted small" }, `${endpointLabel(rule.source)} → ${endpointLabel(rule.destination)} · ${serviceLabel(rule.service)}`),
        rulePending(rule, index) ? h("div", { class: "muted small" }, "Pending apply") : null),
      rule.enabled ? statusEl(rule.action === "allow" ? "ok" : "bad", firewallAction(rule.action)) : h("span", { class: "muted small" }, "Disabled")))
      .filter(Boolean);
    return card("Firewall Rules", null, rules.length ? h("ol", { class: "list" }, rules)
      : h("div", { class: "empty" }, focus ? "No matching firewall rules." : "No firewall rules."));
  }

  function deviceSummary() {
    const select = firewallSelect([["", "Pick a device…"], ...data.devices.map(d => [d.mac, d.name])], deviceId,
      event => { location.hash = event.target.value ? firewallDeviceLink(event.target.value) : "#firewall"; });
    const list = (label, own, other) => {
      const rules = data.rules.filter(rule => describesDevice(rule[own], focus));
      return h("div", {}, h("h3", {}, label),
        rules.length ? h("ul", { class: "list" }, rules.map(rule => h("li", {},
          `${firewallAction(rule.action)} ${endpointLabel(rule[other])} · ${serviceLabel(rule.service)}`,
          !rule.enabled ? h("span", { class: "muted small" }, "Disabled") : null))) :
          h("p", { class: "muted small" }, "No matching rules."));
    };
    return card("Device rules", null, firewallField("Device", select),
      focus ? h("div", { class: "grid g-2 card-section" }, list("Outgoing", "source", "destination"), list("Incoming", "destination", "source")) : null,
      focus ? h("p", { class: "muted small" }, "Network defaults still apply. Same-subnet traffic can stay on the switch or access point.") : null);
  }

  function ruleTable() {
    let dragged;
    const move = async (id, index, focusId) => {
      const ids = data.rules.map(rule => rule.id);
      const from = ids.indexOf(id);
      if (from < 0 || from === index) return;
      ids.splice(from, 1);
      ids.splice(index, 0, id);
      await action("reorder-rules", { ids }, "Rule order staged");
      if (focusId) document.getElementById(focusId)?.focus();
    };
    const rows = data.rules.map((rule, index) => {
      if (!matchesFocus(rule)) return null;
      const name = rule.name;
      const up = `firewall-${rule.id}-up`, down = `firewall-${rule.id}-down`;
      const moveButton = (label, delta, id, disabled, nextDisabled) => firewallButton(delta < 0 ? "↑" : "↓",
        () => move(rule.id, index + delta, nextDisabled ? (delta < 0 ? down : up) : id),
        { id, disabled, "aria-label": `Move ${name} ${label}`, title: `Move ${label}` });
      return h("tr", {
        ondragover: event => { if (dragged) event.preventDefault(); },
        ondrop: event => { if (dragged) { event.preventDefault(); move(dragged, index); } },
      },
        h("td", {}, focus ? index + 1 : [h("span", { class: "firewall-drag", draggable: true, title: "Drag to reorder",
          ondragstart: event => { dragged = rule.id; event.dataTransfer.setData("text/plain", rule.id); },
          ondragend: () => { dragged = null; } }, index + 1),
          h("div", { class: "firewall-reorder" }, moveButton("up", -1, up, index === 0, index === 1),
            moveButton("down", 1, down, index === data.rules.length - 1, index === data.rules.length - 2))]),
        h("td", {}, h("input", { type: "checkbox", checked: rule.enabled, "aria-label": `Enable ${name}`,
          onchange: async event => {
            const input = event.currentTarget;
            input.disabled = true;
            try { await change("save-rule", { rule: { ...rule, enabled: input.checked } }, "Rule staged"); draw(); }
            catch (error) { input.checked = rule.enabled; input.disabled = false; toast(error.message, true); }
          } })),
        h("td", {}, h("strong", {}, name), rulePending(rule, index) ? h("div", { class: "small muted" }, "Pending apply") : null,
          rule.log ? h("div", { class: "small muted" }, "Logging on") : null),
        h("td", {}, endpointLabel(rule.source)),
        h("td", {}, endpointLabel(rule.destination)),
        h("td", {}, serviceLabel(rule.service)),
        h("td", {}, statusEl(rule.action === "allow" ? "ok" : "bad", firewallAction(rule.action))),
        h("td", {}, h("div", { class: "firewall-row-actions" },
          firewallButton("Edit", () => editRule(rule), { "aria-label": `Edit ${name}` }),
          firewallButton("Clone", () => editRule({ ...rule, id: undefined, name: `${name} (copy)` }), { "aria-label": `Clone ${name}` }),
          firewallButton("Delete", async () => {
            if (await confirmDialog(`Delete ${name}?`, "This removes the rule when pending changes are applied.", "Delete rule", true))
              action("delete-rule", { id: rule.id }, "Rule removal staged");
          }, { "aria-label": `Delete ${name}` }))));
    }).filter(Boolean);
    return card("Firewall Rules", firewallButton("New rule", () => editRule()),
      data.legacyMedia && !data.mediaMigrated ? h("div", { class: "card-actions" },
        firewallButton("Preview media migration", previewMigration)) : null,
      rows.length ? h("div", { class: "table-wrap" }, h("table", {},
        h("thead", {}, h("tr", {}, ["Order", "Enabled", "Name", "Source", "Destination", "Service", "Action", "Actions"].map(label => h("th", { scope: "col" }, label)))),
        h("tbody", {}, rows))) : h("div", { class: "empty" }, "No firewall rules."));
  }

  function serviceList() {
    const list = h("ul", { class: "list firewall-service-list" }, data.services.map(service =>
      h("li", {}, h("div", {}, h("strong", {}, service.name), h("div", { class: "muted small mono" }, firewallEntries(service.entries))),
        !service.builtin ? h("div", { class: "firewall-row-actions" },
          firewallButton("Edit", () => editService(service, draw), { "aria-label": `Edit ${service.name}` }),
          firewallButton("Delete", async () => {
            if (await confirmDialog(`Delete ${service.name}?`, "This removes the service when pending changes are applied.", "Delete service", true))
              action("delete-service", { id: service.id }, "Service removal staged");
          }, { "aria-label": `Delete ${service.name}` })) : null)));
    return card("Service Objects", firewallButton("+ New custom service", () => editService(null, draw)), list);
  }

  function draw() {
    if (advanced && focus) root.replaceChildren(deviceSummary(), ruleTable());
    else if (advanced) root.replaceChildren(h("div", { class: "grid firewall-advanced" }, ruleTable(), serviceList()));
    else root.replaceChildren(quickRule(), basicRules(), deviceSummary());
  }
  draw();
}
