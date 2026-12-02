/* Firewall navigation and policy editor. The backend advertises policy support. */
let firewallPolicy = false;

const firewallDeviceLink = mac => `#firewall/device/${encodeURIComponent(mac)}`;
const firewallSections = {
  rules: "Rules", services: "Service Objects", filtering: "Filtering", forwarding: "UPnP & Port Forwarding",
};

function viewFirewall(root) {
  const [, route, deviceId] = location.hash.slice(1).split("/");
  const advanced = advancedOn();
  const section = Object.hasOwn(firewallSections, route) ? route : firewallPolicy ? "rules" : "forwarding";
  const host = h("div", { class: "grid" });
  const visible = ["rules", "services", "filtering", "forwarding"].filter(id =>
    (firewallPolicy || !["rules", "services"].includes(id)) && (advanced || id === "forwarding"));
  const nav = h("nav", { class: "firewall-sections", "aria-label": "Firewall sections" },
    firewallPolicy && !advanced ? h("a", { href: "#firewall", "aria-current": section === "rules" ? "page" : null }, "Quick Access") : null,
    visible.map(id => h("a", { href: `#firewall/${id}`, "aria-current": id === section ? "page" : null }, firewallSections[id])));
  root.append(h("div", { class: "firewall-nav" }, nav,
    h("button", { class: "btn btn-secondary btn-sm", "aria-label": "Advanced firewall mode", "aria-pressed": String(advanced),
      onclick: () => {
        setAdvanced(!advanced);
        if (location.hash === "#firewall") rerender();
        else location.hash = "#firewall";
      } }, advanced ? "Mode: Advanced" : "Mode: Basic")), host);

  if (section === "filtering" || (section === "services" && firewallPolicy)) {
    if (!advanced) {
      host.append(card(firewallSections[section], null,
        h("button", { class: "btn btn-primary", onclick: () => { setAdvanced(true); rerender(); } }, "Show advanced settings")));
      return;
    }
  }
  if (section === "filtering") { viewFiltering(host); return; }
  if (section === "forwarding" || !firewallPolicy) { viewUpnp(host); return; }

  const policy = h("div", { class: "grid firewall-policy" }, h("div", { class: "loading" }, "Loading firewall policy…"));
  host.append(h("div", { class: "alert alert-warn small" }, "Demo policy · Changes apply to sample data."), policy);
  if (!advanced && !deviceId) {
    const forwarding = h("details", { class: "card firewall-forwarding" }, h("summary", {}, firewallSections.forwarding));
    host.append(forwarding);
    viewUpnp(forwarding);
  }
  api("firewall-policy").then(data => firewallPolicyEditor(policy, data, section, advanced, deviceId))
    .catch(error => policy.replaceChildren(h("div", { class: "alert alert-bad" }, error.message)));
}

const firewallProtocols = [["tcp", "TCP"], ["udp", "UDP"], ["both", "TCP & UDP"]];
const firewallAction = action => action === "allow" ? "Allow" : "Block";
const firewallEntries = entries => entries.map(({ proto, ports }) => `${ports}/${proto === "both" ? "tcp+udp" : proto}`).join(", ");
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

function firewallPolicyEditor(root, data, section, advanced, encodedDevice) {
  const deviceId = data.devices.find(d => encodeURIComponent(d.mac) === encodedDevice)?.mac || "";
  const focus = data.devices.find(d => d.mac === deviceId);
  const endpointChoices = () => [
    ["any:", "Any LAN"],
    ...data.devices.map(d => [`device:${d.mac}`, `${d.name} (${data.networks.find(n => n.name === d.vlan)?.label || d.vlan})`]),
    ...data.networks.map(n => [`network:${n.name}`, n.label]),
    ...data.groups.map(g => [`group:${g.id}`, g.name]),
  ];
  const endpointKey = value => value ? `${value.type}:${value.ids[0] || ""}` : "";
  const endpointValue = key => {
    const colon = key.indexOf(":");
    const id = key.slice(colon + 1);
    return { type: key.slice(0, colon), ids: id ? [id] : [] };
  };
  const endpointLabel = endpoint =>
    [...endpointChoices(), ["wan:", "WAN"]].find(([key]) => key === endpointKey(endpoint))?.[1] || "Unavailable";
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
  const editService = (service, saved) => {
    const name = h("input", { type: "text", value: service?.name || "", required: true, maxlength: 80 });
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
    (service?.entries || [undefined]).forEach(add);
    const error = h("div", { class: "alert alert-bad", role: "alert", hidden: true });
    modal({ title: service ? "Edit service" : "New custom service",
      body: h("div", { class: "grid" }, error, firewallField("Service name", name), rows,
        h("div", {}, firewallButton("Add port entry", () => add()))),
      foot: close => [
        firewallButton("Save service", async event => {
          const button = event.currentTarget;
          button.disabled = true;
          try {
            if (!name.value.trim()) throw new Error("Enter a service name.");
            const fields = { name: name.value.trim(), entries: entries.map(entry => entry.value()) };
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
    const source = firewallSelect([["", "Pick a source…"], ...endpointChoices()],
      endpointKey(rule?.source) || (focus ? `device:${focus.mac}` : ""));
    const destination = firewallSelect([["", "Pick a destination…"], ...endpointChoices(), ["wan:", "WAN"]], endpointKey(rule?.destination));
    const decision = firewallSelect([["allow", "Allow"], ["block", "Block"]], rule?.action || "allow");
    const inline = firewallEntry(rule?.service?.entries?.[0]);
    const inlineFields = h("div", { class: "firewall-entry" }, inline.fields);
    const serviceOptions = () => [["", "Pick a service…"], ["any", "Any service"], ["custom", "Custom port or range"],
      ...data.services.map(s => [s.id, `${s.name} (${firewallEntries(s.entries)})`])];
    const service = firewallSelect(serviceOptions(), rule?.service?.serviceId || rule?.service?.type || "");
    const enabled = h("input", { type: "checkbox", checked: rule?.enabled ?? true });
    const log = h("input", { type: "checkbox", checked: rule?.log ?? false });
    const preview = h("p", { class: "muted small", "aria-live": "polite" });
    const update = () => {
      inlineFields.hidden = service.value !== "custom";
      if (!source.value || !destination.value) {
        preview.textContent = quick ? `New rules go at position ${data.rules.length + 1}. First match wins.` : "";
        return;
      }
      const direction = `${firewallAction(decision.value)} ${source.selectedOptions[0]?.text} → ${destination.selectedOptions[0]?.text}`;
      const covers = (previous, selected) => endpointKey(previous) === selected || (previous.type === "any" && selected !== "wan:");
      const earlier = quick && data.rules.find(other => other.enabled &&
        covers(other.source, source.value) && covers(other.destination, destination.value) &&
        (other.service.type === "any" || other.service.serviceId === service.value));
      preview.textContent = quick
        ? `${direction} · Position ${data.rules.length + 1}${earlier ? ` · Matched first by “${earlier.name}”` : " · First match wins"}`
        : direction;
    };
    [source, destination, decision, service].forEach(input => input.addEventListener("change", update));
    update();
    const newService = firewallButton("+ New custom service", () => editService(null, id => {
      service.replaceChildren(...serviceOptions().map(([key, label]) => h("option", { value: key }, label)));
      service.value = id;
      update();
      service.focus();
    }));
    const form = h("div", { class: "grid" },
      quick ? null : firewallField("Rule name", name),
      h("div", { class: "firewall-rule-fields" }, firewallField("Source", source), firewallField("Action", decision),
        firewallField("Destination", destination), firewallField("Service", service)),
      inlineFields,
      quick ? null : h("div", { class: "firewall-checks" }, h("label", {}, enabled, " Enabled"), h("label", {}, log, " Log matches")),
      h("div", { class: "firewall-form-foot" }, preview, newService));
    return { form, source, value() {
      if (!source.value || !destination.value) throw new Error("Choose a source and destination.");
      const type = service.value;
      if (!type) throw new Error("Choose a service.");
      return {
        ...(rule?.id ? { id: rule.id } : {}),
        name: name.value.trim() || `${firewallAction(decision.value)} ${source.selectedOptions[0].text} → ${destination.selectedOptions[0].text}`,
        enabled: enabled.checked, log: log.checked, action: decision.value,
        source: endpointValue(source.value), destination: endpointValue(destination.value),
        service: type === "any" ? { type } : type === "custom" ? { type, entries: [inline.value()] } :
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
      const applied = data.appliedRules.find(r => r.id === rule.id);
      const pending = JSON.stringify(applied) !== JSON.stringify(rule) || data.appliedRules.indexOf(applied) !== index ||
        (rule.service.serviceId && JSON.stringify(data.services.find(s => s.id === rule.service.serviceId)) !==
          JSON.stringify(data.appliedServices.find(s => s.id === rule.service.serviceId)));
      const name = rule.name;
      const up = `firewall-${rule.id}-up`, down = `firewall-${rule.id}-down`;
      const moveButton = (label, delta, id, disabled, nextDisabled) => firewallButton(delta < 0 ? "↑" : "↓",
        () => move(rule.id, index + delta, nextDisabled ? (delta < 0 ? down : up) : id),
        { id, disabled, "aria-label": `Move ${name} ${label}`, title: `Move ${label}` });
      return h("tr", {
        ondragover: event => { if (dragged) event.preventDefault(); },
        ondrop: event => { if (dragged) { event.preventDefault(); move(dragged, index); } },
      },
        h("td", {}, h("span", { class: "firewall-drag", draggable: true, title: "Drag to reorder",
          ondragstart: event => { dragged = rule.id; event.dataTransfer.setData("text/plain", rule.id); },
          ondragend: () => { dragged = null; } }, index + 1),
          h("div", { class: "firewall-reorder" }, moveButton("up", -1, up, index === 0, index === 1),
            moveButton("down", 1, down, index === data.rules.length - 1, index === data.rules.length - 2))),
        h("td", {}, h("input", { type: "checkbox", checked: rule.enabled, "aria-label": `Enable ${name}`,
          onchange: async event => {
            const input = event.currentTarget;
            input.disabled = true;
            try { await change("save-rule", { rule: { ...rule, enabled: input.checked } }, "Rule staged"); draw(); }
            catch (error) { input.checked = rule.enabled; input.disabled = false; toast(error.message, true); }
          } })),
        h("td", {}, h("strong", {}, name), pending ? h("div", { class: "small muted" }, "Pending apply") : null,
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
    });
    return card("Firewall Rules", firewallButton("New rule", () => editRule()),
      rows.length ? h("div", { class: "table-wrap" }, h("table", {},
        h("thead", {}, h("tr", {}, ["Order", "Enabled", "Name", "Source", "Destination", "Service", "Action", "Actions"].map(label => h("th", { scope: "col" }, label)))),
        h("tbody", {}, rows))) : h("div", { class: "empty" }, "No firewall rules."));
  }

  function serviceList(manage = false) {
    const list = h("ul", { class: "list firewall-service-list" }, data.services.map(service =>
      h("li", {}, h("div", {}, h("strong", {}, service.name), h("div", { class: "muted small mono" }, firewallEntries(service.entries))),
        manage && !service.builtin ? h("div", { class: "firewall-row-actions" },
          firewallButton("Edit", () => editService(service, draw), { "aria-label": `Edit ${service.name}` }),
          firewallButton("Delete", async () => {
            if (await confirmDialog(`Delete ${service.name}?`, "This removes the service when pending changes are applied.", "Delete service", true))
              action("delete-service", { id: service.id }, "Service removal staged");
          }, { "aria-label": `Delete ${service.name}` })) : null)));
    return card("Service Objects", firewallButton("+ New custom service", () => editService(null, draw)),
      list, manage ? null : h("a", { href: "#firewall/services" }, "Manage service objects"));
  }

  function draw() {
    if (section === "services") root.replaceChildren(serviceList(true));
    else if (advanced && !focus) root.replaceChildren(h("div", { class: "grid firewall-advanced" }, ruleTable(), serviceList()));
    else root.replaceChildren(quickRule(), deviceSummary());
  }
  draw();
}
