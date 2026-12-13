/* Firewall navigation and policy editor. The backend advertises policy support. */
let firewallPolicy = false;
let firewallDemo = false;

const firewallDeviceLink = mac => `#firewall/device/${encodeURIComponent(mac)}`;
const portForwardDeviceLink = mac => `#firewall/forwarding/${encodeURIComponent(mac)}`;
const firewallSections = {
  rules: "Rules", forwarding: "UPnP & Port Forwarding", discovery: "App discovery",
};
// Rules and App discovery need the rule engine; the relay only follows the rules
const firewallSectionAvailable = id => firewallPolicy || id === "forwarding";
function currentFirewallSection() {
  const route = location.hash.split("/")[1];
  return Object.hasOwn(firewallSections, route) && firewallSectionAvailable(route) ? route : firewallPolicy ? "rules" : "forwarding";
}
function firewallSectionLinks(advanced) {
  return Object.entries(firewallSections)
    .filter(([id]) => firewallSectionAvailable(id));
}

function viewFirewall(root) {
  const [, , deviceId] = location.hash.slice(1).split("/");
  const advanced = advancedOn();
  const section = currentFirewallSection();
  const host = h("div", { class: "grid" });
  root.append(host);

  if (section === "forwarding") {
    if (!firewallPolicy) { viewUpnp(host, advanced); return; }
    const forwards = h("div", { class: "grid" }), automatic = h("div", { class: "grid" });
    host.append(h("div", { class: advanced ? "grid" : "grid g-2" }, forwards, automatic));
    const reloadForwards = viewPortForwards(forwards, advanced, deviceId);
    viewUpnp(automatic, advanced, reloadForwards);
    return;
  }

  if (section === "discovery") { viewDiscovery(host); return; }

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

function firewallEntry(entry = { proto: "tcp", ports: "" }, single = false) {
  const protocol = firewallSelect(firewallProtocols, entry.proto);
  const ports = h("input", { type: "text", value: entry.ports, placeholder: single ? "8080" : "443 or 8000-8100",
    required: true, inputmode: single ? "numeric" : "text" });
  return {
    fields: [firewallField("Protocol", protocol), firewallField(single ? "Device port" : "Port or range", ports)],
    value() {
      const range = /^(\d{1,5})(?:\s*-\s*(\d{1,5}))?$/.exec(ports.value.trim());
      const first = range ? Number(range[1]) : 0;
      const last = range?.[2] ? Number(range[2]) : first;
      if (first < 1 || last > 65535 || first > last) throw new Error("Enter a port from 1 to 65535 or an ascending port range.");
      if (single && range[2]) throw new Error("Enter one device port per row.");
      return { proto: protocol.value, ports: first === last ? String(first) : `${first}-${last}` };
    },
  };
}

const addressTypes = ["address", "addressObject"];
const addressLines = value => value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
function addressSummary(selector, objects) {
  if (!selector) return "Any WAN source";
  if (selector.type === "addressObject") return objects.find(o => o.id === selector.ids[0])?.name || "Unavailable address object";
  const entries = selector.entries || [];
  return entries.slice(0, 3).join(", ") + (entries.length > 3 ? ` +${entries.length - 3} more` : "");
}
function addressInputs(label, current, objects, networks, destination, onChange) {
  const object = firewallSelect([["", "Choose an address object…"], ...objects.map(o => [o.id, o.name])],
    current?.ids?.[0] || "", onChange);
  const entries = h("textarea", { rows: 4, placeholder: "One IP address or CIDR per line", oninput: onChange });
  entries.value = (current?.entries || []).join("\n");
  const scope = firewallSelect([["", "Choose a scope…"], ["*", "Any LAN"], ...networks.map(n => [n.name, n.label]),
    ...(destination ? [["wan", "WAN (internet)"]] : [])], current?.scope || "", onChange);
  const objectField = firewallField(`${label} address object`, object);
  const entriesField = firewallField(`${label} IP addresses or CIDRs`, entries);
  const scopeField = firewallField(`${label} address scope`, scope);
  const field = h("div", { class: "grid" }, objectField, entriesField, scopeField);
  const draw = (type, scoped = true) => {
    field.hidden = !addressTypes.includes(type);
    objectField.hidden = type !== "addressObject";
    entriesField.hidden = type !== "address";
    scopeField.hidden = !scoped;
  };
  const value = (type, scoped = true) => {
    if (!addressTypes.includes(type)) return null;
    const result = type === "addressObject" ? (object.value ? { type, ids: [object.value] } : null)
      : (addressLines(entries.value).length ? { type, ids: [], entries: addressLines(entries.value) } : null);
    return result && (!scoped || scope.value) ? { ...result, ...(scoped ? { scope: scope.value } : {}) } : null;
  };
  return { field, object, draw, value };
}

function portForwardConflictDialog(message, lease, reload = rerender) {
  const error = h("div", { class: "alert alert-bad", role: "alert", hidden: true });
  modal({ title: "UPnP lease holds a public port", body: [h("p", {}, message),
    h("p", {}, "Closing the lease takes effect immediately. Apply your changes to reserve the port."), error],
    foot: close => [firewallButton("Close lease", async ev => {
      const button = ev.currentTarget;
      button.disabled = true;
      try {
        await api("upnp-close", lease.proto, String(lease.ext_port));
        close(); reload();
        toast("UPnP lease closed");
      } catch (e) {
        error.hidden = false; error.textContent = e.message; button.disabled = false;
      }
    }, { class: "btn btn-primary" }), firewallButton("Cancel", close)],
  });
}

function viewPortForwards(root, advanced, encodedDevice) {
  let data;
  async function load() {
    try { data = await api("port-forwards"); draw(); }
    catch (error) { root.replaceChildren(h("div", { class: "alert alert-bad" }, error.message)); }
  }
  async function change(operation, fields) {
    data = await api("port-forward-set", JSON.stringify({ operation, revision: data.revision, ...fields }));
    refreshPending();
    draw();
  }
  function edit(forward, target) {
    const name = h("input", { type: "text", maxlength: 100, value: forward?.name || "" });
    const device = firewallSelect([["", "Pick a reserved device..."], ...data.devices.map(d =>
      [d.mac, `${d.name} (${d.label})`])], forward?.device || target || "");
    const apps = data.services.filter(app => app.entries.every(e => /^\d+$/.test(e.ports)));
    const app = firewallSelect([["custom", "Specific ports"], ...apps.map(x => [x.id, `${x.name} (${firewallEntries(x.entries)})`])],
      forward?.service.serviceId || "custom");
    const publicPort = h("input", { type: "number", min: 1, max: 65535, step: 1,
      placeholder: "Same as device port", value: forward?.externalPort });
    const enabled = h("input", { type: "checkbox", checked: forward?.enabled ?? true });
    const confirmed = h("input", { type: "checkbox", checked: forward?.confirmAdmin });
    const adminCheck = h("label", { class: "switch" }, confirmed, "Confirm public access to this device on an admin network");
    const restriction = firewallSelect([["", "Any WAN source"], ["address", "IP addresses or CIDRs"], ["addressObject", "Saved address object"]], forward?.source?.type || "");
    const sourceFields = addressInputs("Source", forward?.source, data.addresses || [], [], false);
    const updateRestriction = () => sourceFields.draw(restriction.value, false);
    restriction.addEventListener("change", updateRestriction);
    updateRestriction();
    const entries = [], rows = h("div", { class: "grid" });
    const custom = h("div", { class: "grid" }, rows, h("div", {}, firewallButton("Add port", () => addPort())));
    function addPort(value) {
      const entry = firewallEntry(value, true);
      const remove = firewallButton("Remove port", () => {
        entries.splice(entries.indexOf(entry), 1);
        row.remove();
        updateRemove();
      });
      entry.remove = remove;
      const row = h("div", { class: "firewall-entry" }, entry.fields, remove);
      entries.push(entry);
      rows.append(row);
      updateRemove();
    }
    function updateRemove() { entries.forEach(entry => { entry.remove.disabled = entries.length === 1; }); }
    const update = () => {
      custom.hidden = app.value !== "custom";
      adminCheck.hidden = !data.devices.find(d => d.mac === device.value)?.admin;
    };
    device.addEventListener("change", () => { confirmed.checked = false; update(); });
    app.addEventListener("change", update);
    (forward?.service.entries || [undefined]).forEach(addPort);
    update();
    const error = h("div", { class: "alert alert-bad", role: "alert", hidden: true });
    modal({ title: forward ? "Edit port forward" : "New port forward",
      body: h("div", { class: "grid" }, error, firewallField("Name", name), firewallField("Device", device),
        firewallField("App or port", app), custom, firewallField("Public port (optional)", publicPort),
        h("div", { class: "muted small" }, "Leave blank to use the device ports. A custom public port needs a single device port."),
        firewallField("Allowed WAN source", restriction), sourceFields.field,
        h("p", { class: "muted small" }, "IPv4 forwarding uses only IPv4 entries from a mixed address object; IPv6-only restrictions are not supported."),
        adminCheck, h("label", { class: "switch" }, enabled, "Enabled")),
      foot: close => [firewallButton("Save port forward", async ev => {
        const button = ev.currentTarget;
        button.disabled = true;
        try {
          if (!name.value.trim() || !device.value) throw new Error("Enter a name and choose a reserved device.");
          if (!publicPort.validity.valid) throw new Error("Enter a public port from 1 to 65535.");
          const service = app.value === "custom" ? { type: "custom", entries: entries.map(entry => entry.value()) }
            : { type: "serviceObject", serviceId: app.value };
          const source = sourceFields.value(restriction.value, false);
          if (restriction.value && !source) throw new Error("Choose an address object or enter allowed source IP addresses.");
          await change("save", { forward: { ...(forward?.id ? { id: forward.id } : {}), name: name.value, device: device.value,
            service, source, enabled: enabled.checked, confirmAdmin: !adminCheck.hidden && confirmed.checked,
            externalPort: publicPort.value === "" ? null : publicPort.valueAsNumber } });
          close();
        } catch (e) {
          error.hidden = false; error.textContent = e.message; button.disabled = false;
        }
      }, { class: "btn btn-primary" }), firewallButton("Cancel", close)],
    });
    name.focus();
  }
  async function act(operation, fields) {
    try { await change(operation, fields); }
    catch (error) { toast(error.message, true); }
  }
  function draw() {
    const focus = data.devices.find(d => encodeURIComponent(d.mac) === encodedDevice);
    const items = data.forwards.filter(f => !focus || f.device === focus.mac);
    const rows = items.map(f => {
      const target = data.devices.find(d => d.mac === f.device);
      const ports = f.mappings.map(m => `${m.publicPort}/${m.proto}${m.publicPort !== m.devicePort ? ` to ${m.devicePort}` : ""}`).join(", ");
      const details = h("span", {}, f.enabled ? "Enabled" : "Disabled", f.source ? h("div", { class: "muted small" }, "Source: " + addressSummary(f.source, data.addresses || [])) : null,
        f.pending ? h("span", { class: "muted small" }, " · Pending apply") : null);
      const actions = h("div", { class: "firewall-row-actions" },
        firewallButton("Edit", () => edit(f), { "aria-label": `Edit ${f.name}` }),
        firewallButton(f.enabled ? "Disable" : "Enable", () => act("save", { forward: { ...f, enabled: !f.enabled } }),
          { "aria-label": `${f.enabled ? "Disable" : "Enable"} ${f.name}` }),
        firewallButton("Delete", async () => {
          if (await confirmDialog(`Delete ${f.name}?`, "The public ports close when pending changes are applied.", "Delete port forward", true))
            act("delete", { id: f.id });
        }, { "aria-label": `Delete ${f.name}` }));
      return advanced ? h("tr", {}, h("td", {}, f.name), h("td", {}, target.name, h("div", { class: "mono small muted" }, target.ip)),
        h("td", {}, ports), h("td", {}, details), h("td", {}, actions))
        : h("li", {}, h("div", {}, h("strong", {}, f.name), h("div", { class: "muted small" }, `${target.name} · ${ports}`), details), actions);
    });
    const conflict = data.conflict;
    root.replaceChildren(card("Port forwards", firewallButton("Add port forward", () => edit(null, focus?.mac)),
      focus ? h("p", {}, focus.name, " · ", h("a", { href: "#firewall/forwarding" }, "Show all port forwards")) : null,
      conflict ? h("div", { class: "alert alert-warn" }, h("p", {}, conflict.error),
        firewallButton("Resolve UPnP conflict", () => portForwardConflictDialog(conflict.error, conflict.lease))) : null,
      !rows.length ? h("div", { class: "empty" }, "No manual port forwards.")
        : advanced ? h("div", { class: "table-wrap" }, h("table", {},
          h("thead", {}, h("tr", {}, ["Name", "Device", "Public ports", "State", "Actions"].map(label => h("th", {}, label)))),
          h("tbody", {}, rows))) : h("ul", { class: "list port-forward-list" }, rows)));
  }
  root.append(h("div", { class: "loading" }, "Loading port forwards..."));
  load();
  return load;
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
    if (addressTypes.includes(endpoint.type))
      return `${addressSummary(endpoint, data.addresses || [])} (${endpoint.scope === "wan" ? "WAN" : endpoint.scope === "*" ? "Any LAN" : data.networks.find(n => n.name === endpoint.scope)?.label || endpoint.scope})`;
    const labels = new Map([...endpointChoices(), ["wan:", "WAN"], ["router:", "Router"]]);
    return (endpoint.ids.length ? endpoint.ids : [""])
      .map(id => labels.get(`${endpoint.type}:${id}`) || "Unavailable").join(", ");
  };
  function ruleEndpoint(label, current, quick, destination) {
    const address = addressInputs(label, current, data.addresses || [], data.networks, destination);
    if (quick) {
      const select = firewallSelect([["", destination ? "Pick a destination…" : "Pick a source…"], ...endpointChoices(),
        ["address:", "IP addresses or CIDRs"], ...(data.addresses || []).map(o => [`addressObject:${o.id}`, `Address object: ${o.name}`]),
        ...(destination ? [["wan:", "WAN"], ["router:", "Router"]] : [])],
        current ? `${current.type}:${current.ids[0] || ""}` : "");
      const load = () => {
        const endpoint = endpointValue(select.value);
        if (endpoint.type === "addressObject") address.object.value = endpoint.ids[0];
        address.draw(endpoint.type);
        // The quick picker already chose the saved object.
        if (endpoint.type === "addressObject") address.object.closest(".firewall-field").hidden = true;
      };
      select.addEventListener("change", load);
      load();
      return { field: h("div", { class: "grid" }, firewallField(label, select), address.field), input: select,
        value: () => { const endpoint = endpointValue(select.value); return !select.value ? null :
          addressTypes.includes(endpoint.type) ? address.value(endpoint.type) : endpoint; } };
    }
    const kinds = [["", "Pick a selector…"], ["any", "Any LAN"], ["device", "Devices"], ["network", "Networks"], ["group", "Groups"],
      ["address", "IP addresses or CIDRs"], ["addressObject", "Saved address object"]];
    if (destination) kinds.push(["wan", "WAN"], ["router", "Router"]);
    const type = firewallSelect(kinds, current?.type || "");
    const ids = h("select", { multiple: true, size: 4 });
    const members = firewallField(`${label} members`, ids);
    const field = h("div", { class: "firewall-field" }, firewallField(label, type), members, address.field);
    const load = (selected = []) => {
      const prefix = type.value + ":";
      const choices = endpointChoices().filter(([key]) => key.startsWith(prefix) && key !== prefix);
      ids.replaceChildren(...choices.map(([key, text]) => {
        const value = key.slice(prefix.length);
        return h("option", { value, selected: selected.includes(value) }, text);
      }));
      members.hidden = !["device", "network", "group"].includes(type.value);
      address.draw(type.value);
    };
    type.addEventListener("change", () => load());
    load(current?.ids);
    return { field, input: type, value: () => {
      if (addressTypes.includes(type.value)) return address.value(type.value);
      const selected = [...ids.selectedOptions].map(option => option.value);
      return type.value && (members.hidden || selected.length) ? { type: type.value, ids: selected } : null;
    } };
  }
  const serviceLabel = service => {
    if (service.type === "any") return "Any port";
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
    modal({ title: service ? "Edit app or port" : "New app or port",
      body: h("div", { class: "grid" }, error, firewallField("Name", name), entries.fields),
      foot: close => [
        firewallButton("Save app or port", async event => {
          const button = event.currentTarget;
          button.disabled = true;
          try {
            if (!name.value.trim()) throw new Error("Enter a service name.");
            const fields = { name: name.value.trim(), entries: entries.value() };
            if (service) fields.id = service.id;
            const id = await change("save-service", { service: fields }, "App or port staged");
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

  function editGroup(group) {
    const name = h("input", { type: "text", value: group?.name || "", required: true, maxlength: 100 });
    const error = h("div", { class: "alert alert-bad", role: "alert", hidden: true });
    modal({ title: group ? "Edit firewall group" : "New firewall group",
      body: h("div", { class: "grid" }, error, firewallField("Name", name)),
      foot: close => [
        firewallButton("Save group", async event => {
          const button = event.currentTarget;
          button.disabled = true;
          try {
            const label = name.value.trim();
            if (!label) throw new Error("Enter a group name.");
            await change("save-group", { group: { ...(group ? { id: group.id } : {}), name: label } }, "Group staged");
            close();
            draw();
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
  }

  function ruleFields(rule, quick) {
    const name = h("input", { type: "text", value: rule?.name || "", maxlength: 100 });
    const source = ruleEndpoint(quick ? "From" : "Source", rule?.source || (focus ? { type: "device", ids: [focus.mac] } : null), quick, false);
    const destination = ruleEndpoint(quick ? "To" : "Destination", rule?.destination, quick, true);
    const decision = firewallSelect([["allow", "Allow"], ["block", "Block"]], rule?.action || "allow");
    // Basic: Allow/Block as two buttons driving the same value
    const decisionButtons = h("div", { class: "segmented", role: "group", "aria-label": "Action" }, [["allow", "Allow"], ["block", "Block"]].map(([value, text]) =>
      h("button", { type: "button", class: "seg-" + value, "aria-pressed": String(decision.value === value), onclick: event => {
        decision.value = value;
        for (const b of event.currentTarget.parentNode.children) b.setAttribute("aria-pressed", String(b === event.currentTarget));
        update();
      } }, text)));
    const inline = quick ? firewallEntry() : entryList(rule?.service?.entries);
    const inlineFields = quick ? h("div", { class: "firewall-entry" }, inline.fields) : inline.fields;
    const serviceOptions = () => [["", "Pick an app or port…"], ["any", "Any port"], ["custom", "One-off port or range"],
      ...data.services.map(s => [s.id, `${s.name} (${firewallEntries(s.entries)})`])];
    const service = firewallSelect(serviceOptions(), rule?.service?.serviceId || rule?.service?.type || "");
    const enabled = h("input", { type: "checkbox", checked: rule?.enabled ?? true });
    const log = h("input", { type: "checkbox", checked: rule?.log ?? false });
    const preview = h(quick ? "div" : "p", { class: quick ? "firewall-preview" : "muted small", "aria-live": "polite" });
    const direction = (from, to) => `${firewallAction(decision.value)} ${endpointLabel(from)} → ${endpointLabel(to)}`;
    const update = () => {
      inlineFields.hidden = service.value !== "custom";
      const from = source.value(), to = destination.value();
      if (!from || !to) {
        preview.replaceChildren(quick ? `Pick who and what. New rules go in as rule ${data.rules.length + 1}; the first matching rule wins.` : "");
        return;
      }
      const covers = (previous, selected) => addressTypes.includes(previous.type) || addressTypes.includes(selected.type) ? false : (previous.type === selected.type && selected.ids.every(id => previous.ids.includes(id)))
        || (previous.type === "any" && !["wan", "router"].includes(selected.type));
      const earlier = quick && data.rules.find(other => other.enabled &&
        covers(other.source, from) && covers(other.destination, to) &&
        (other.service.type === "any" || other.service.serviceId === service.value));
      if (!quick) { preview.textContent = direction(from, to); return; }
      // Basic: say what the rule does in plain words
      const svc = service.value === "any" || !service.value ? "any port" : service.value === "custom" ? "the port below"
        : (() => { const s = data.services.find(x => x.id === service.value); return s ? `${s.name} (${firewallEntries(s.entries)})` : "that service"; })();
      const a = endpointLabel(from), b = endpointLabel(to);
      const sentence = to.type === "router" && decision.value === "allow"
        ? `${a} is exempt from later custom router blocks on ${svc}; existing router access protections still apply.`
        : decision.value === "allow"
        ? `${a} can open connections to ${b} on ${svc}. Replies come back; ${b} can't open connections to ${a} unless another rule allows it.`
        : `${a} can't open connections to ${b} on ${svc}.`;
      const n = data.rules.length + 1;
      preview.replaceChildren(h("div", {}, sentence),
        h("div", { class: earlier ? "small warn-text" : "muted small" }, earlier
          ? `Rule ${data.rules.indexOf(earlier) + 1}, “${earlier.name}”, matches this traffic first, so this rule would change nothing.`
          : `Goes in as rule ${n} of ${n}. The first matching rule wins.`));
    };
    [source.field, destination.field, decision, service].forEach(input => input.addEventListener("change", update));
    update();
    const newService = firewallButton("+ Add an app or port", () => editService(null, id => {
      service.replaceChildren(...serviceOptions().map(([key, label]) => h("option", { value: key }, label)));
      service.value = id;
      update();
      service.focus();
    }));
    const form = h("div", { class: "grid" },
      quick ? null : firewallField("Rule name", name),
      h("div", { class: "firewall-rule-fields" }, source.field,
        quick ? h("div", { class: "firewall-field" }, h("span", { class: "firewall-field-label" }, "Action"), decisionButtons) : firewallField("Action", decision),
        destination.field, firewallField("App or port", service)),
      inlineFields,
      quick ? null : h("div", { class: "firewall-checks" }, h("label", {}, enabled, " Enabled"), h("label", {}, log, " Log matches")),
      quick ? h("div", { class: "firewall-form-foot" }, newService) : h("div", { class: "firewall-form-foot" }, preview, newService),
      quick ? preview : null);
    return { form, source: source.input, value() {
      const from = source.value(), to = destination.value();
      if (!from || !to) throw new Error("Choose a source and destination.");
      const type = service.value;
      if (!type) throw new Error("Choose a service.");
      if (decision.value === "block" && ["device", "group"].includes(to.type)) {
        const selected = data.devices.filter(d => to.type === "device" ? to.ids.includes(d.mac) : d.groups.some(g => to.ids.includes(g)));
        if (selected.some(d => data.networks.find(n => n.name === d.vlan)?.ipv6 != null))
          throw new Error("A destination device or group block requires IPv4-only networks. Use a destination network rule, or a source device rule.");
      }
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
    return card("Add a rule", null, fields.form, error, h("div", { class: "card-actions" }, saveRule("Add rule", fields, error),
      h("span", { class: "muted small" }, "Staged until you Apply.")));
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
    const changedAddress = [rule.source, rule.destination].some(e => e.type === "addressObject" &&
      firewallFingerprint((data.addresses || []).find(o => o.id === e.ids[0])) !==
      firewallFingerprint((data.appliedAddresses || []).find(o => o.id === e.ids[0])));
    return changedAddress || firewallFingerprint(applied) !== firewallFingerprint(rule) || data.appliedRules.indexOf(applied) !== index ||
      (serviceId && firewallFingerprint(data.services.find(s => s.id === serviceId)) !==
        firewallFingerprint(data.appliedServices.find(s => s.id === serviceId)));
  }

  // Devices a rule names directly or through a group; network-wide rules show under Networks
  function reachCards() {
    const named = endpoint => endpoint.type === "device" || endpoint.type === "group";
    const lines = (device, own, other, yes, no) => data.rules
      .filter(rule => rule.enabled && named(rule[own]) && describesDevice(rule[own], device))
      .map(rule => `${rule.action === "allow" ? yes : no} ${endpointLabel(rule[other])} · ${serviceLabel(rule.service)}`);
    const cards = data.devices.map(device => {
      const out = lines(device, "source", "destination", "Reaches", "Blocked from");
      const inc = lines(device, "destination", "source", "Reached by", "Blocked:");
      if (!out.length && !inc.length) return null;
      const net = data.networks.find(n => n.name === device.vlan);
      return h("div", { class: "card reach-card" },
        h("div", { class: "reach-head" }, h("strong", {}, device.name), h("span", { class: "muted small" }, net?.label || device.vlan)),
        h("ul", { class: "reach-lines" }, [...out, ...inc].map(text => h("li", { class: "small" }, text))),
        h("a", { class: "small", href: firewallDeviceLink(device.mac) }, `Rules for ${device.name}`));
    }).filter(Boolean);
    const pick = firewallSelect([["", "Another device…"], ...data.devices.map(d => [d.mac, d.name])], "",
      event => { if (event.target.value) location.hash = firewallDeviceLink(event.target.value); });
    pick.setAttribute("aria-label", "Show rules for a device");
    return h("section", { class: "reach" },
      h("div", { class: "reach-title" }, h("h2", {}, "What each device can reach"), pick),
      h("p", { class: "muted small" }, "Devices named in rules. Everything else follows each network's access settings (Networks → Who can reach whom)."),
      cards.length ? h("div", { class: "reach-grid" }, cards) : h("div", { class: "card empty" }, "No rules name a device yet."));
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
    // `index`: where the rule goes in the list without it (so "before rule X" is X's index there)
    const move = async (id, index, focusId) => {
      const ids = data.rules.map(rule => rule.id);
      const from = ids.indexOf(id);
      if (from < 0 || from === index || index < 0 || index >= ids.length) return;
      ids.splice(from, 1);
      ids.splice(index, 0, id);
      await action("reorder-rules", { ids }, "Rule order staged");
      if (focusId) document.getElementById(focusId)?.focus();
    };
    const body = h("tbody", {});
    // Pointer dragging (mouse, touch, pen) by the grip: the row follows the pointer, a line
    // shows where it lands, and the page scrolls near the top and bottom edges.
    let drag = null;
    const visibleRows = () => [...body.querySelectorAll("tr[data-rule]")];
    const clearMarks = () => visibleRows().forEach(row => row.classList.remove("drop-before", "drop-after"));
    const slotAt = y => {
      const others = visibleRows().filter(row => row !== drag.row);
      const slot = others.findIndex(row => { const box = row.getBoundingClientRect(); return y < box.top + box.height / 2; });
      return { others, slot: slot < 0 ? others.length : slot };
    };
    const mark = () => {
      clearMarks();
      const { others, slot } = slotAt(drag.y);
      if (slot < others.length) others[slot].classList.add("drop-before");
      else if (others.length) others[others.length - 1].classList.add("drop-after");
    };
    const follow = () => {
      if (!drag) return;
      const edge = 64, height = window.innerHeight;
      const step = drag.y < edge ? -Math.ceil((edge - drag.y) / 4) : drag.y > height - edge ? Math.ceil((drag.y - height + edge) / 4) : 0;
      if (step) window.scrollBy(0, step);
      drag.row.style.transform = `translateY(${drag.y - drag.startY + window.scrollY - drag.startScroll}px)`;
      mark();
      drag.frame = requestAnimationFrame(follow);
    };
    const endDrag = (commit) => {
      if (!drag) return;
      const { row, id, frame, grip } = drag;
      cancelAnimationFrame(frame);
      const { others, slot } = slotAt(drag.y);
      drag = null;
      row.classList.remove("dragging");
      row.style.transform = "";
      clearMarks();
      document.removeEventListener("keydown", escape, true);
      if (!commit) return;
      const without = data.rules.map(rule => rule.id).filter(key => key !== id);
      const index = slot < others.length ? without.indexOf(others[slot].dataset.rule)
        : others.length ? without.indexOf(others[others.length - 1].dataset.rule) + 1 : 0;
      move(id, index, grip.id);
    };
    const escape = event => { if (event.key === "Escape") { event.preventDefault(); endDrag(false); } };
    const startDrag = (event, rule) => {
      if (drag || (event.pointerType === "mouse" && event.button !== 0)) return;
      event.preventDefault();
      const grip = event.currentTarget;
      const row = grip.closest("tr");
      try { grip.setPointerCapture(event.pointerId); } catch { /* not a live pointer: moves still reach the grip */ }
      drag = { id: rule.id, row, grip, startY: event.clientY, y: event.clientY, startScroll: window.scrollY };
      row.classList.add("dragging");
      document.addEventListener("keydown", escape, true);
      drag.frame = requestAnimationFrame(follow);
    };
    const gripEvents = rule => ({
      onpointerdown: event => startDrag(event, rule),
      onpointermove: event => { if (drag) { event.preventDefault(); drag.y = event.clientY; } },
      onpointerup: () => endDrag(true),
      onpointercancel: () => endDrag(false),
      onlostpointercapture: () => endDrag(true),
    });
    const rows = data.rules.map((rule, index) => {
      if (!matchesFocus(rule)) return null;
      const name = rule.name;
      const up = `firewall-${rule.id}-up`, down = `firewall-${rule.id}-down`, grip = `firewall-${rule.id}-grip`;
      const moveButton = (label, delta, id, disabled, nextDisabled) => firewallButton(delta < 0 ? "↑" : "↓",
        () => move(rule.id, index + delta, nextDisabled ? (delta < 0 ? down : up) : id),
        { id, disabled, "aria-label": `Move ${name} ${label}`, title: `Move ${label}` });
      const position = h("input", { type: "number", class: "firewall-position", min: 1, max: data.rules.length, value: index + 1,
        inputmode: "numeric", "aria-label": `Position of ${name} (1 to ${data.rules.length})`, title: "Move to position…",
        onkeydown: event => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } },
        onchange: event => {
          const wanted = Math.round(Number(event.currentTarget.value));
          if (!Number.isFinite(wanted) || wanted < 1 || wanted > data.rules.length) { event.currentTarget.value = index + 1; return; }
          move(rule.id, wanted - 1, `firewall-${rule.id}-position`);
        } });
      position.id = `firewall-${rule.id}-position`;
      const pending = rulePending(rule, index), isNew = !data.appliedRules.some(r => r.id === rule.id);
      return h("tr", { class: pending ? "pending-row" : null, "data-rule": rule.id },
        h("td", { class: "rule-order" }, h("div", { class: "firewall-order" },
          h("button", { type: "button", id: grip, class: "firewall-grip", title: "Drag to reorder",
            "aria-label": `Drag ${name} to reorder (or use the position box and arrows)`, ...gripEvents(rule) },
            h("span", { "aria-hidden": "true" }, "⠿")),
          h("div", { class: "firewall-position-stack" }, position,
            h("div", { class: "firewall-reorder" }, moveButton("up", -1, up, index === 0, index === 1),
              moveButton("down", 1, down, index === data.rules.length - 1, index === data.rules.length - 2))))),
        h("td", { "data-label": "On" }, h("input", { type: "checkbox", checked: rule.enabled, "aria-label": `Enable ${name}`,
          onchange: async event => {
            const input = event.currentTarget;
            input.disabled = true;
            try { await change("save-rule", { rule: { ...rule, enabled: input.checked } }, "Rule staged"); draw(); }
            catch (error) { input.checked = rule.enabled; input.disabled = false; toast(error.message, true); }
          } })),
        h("td", { class: "rule-name" }, h("strong", {}, name), isNew ? h("span", { class: "badge new" }, "New") : null,
          pending ? h("div", { class: "small muted" }, "Pending apply") : null),
        h("td", { "data-label": "From" }, endpointLabel(rule.source)),
        h("td", { "data-label": "To" }, endpointLabel(rule.destination)),
        h("td", { "data-label": "App or port" }, serviceLabel(rule.service)),
        h("td", { "data-label": "Action" }, statusEl(rule.action === "allow" ? "ok" : "bad", firewallAction(rule.action))),
        h("td", { class: "muted", "data-label": "Log" }, rule.log ? "On" : "Off"),
        h("td", { class: "rule-actions" }, h("div", { class: "firewall-row-actions" },
          firewallButton("Edit", () => editRule(rule), { "aria-label": `Edit ${name}` }),
          firewallButton("Clone", () => editRule({ ...rule, id: undefined, name: `${name} (copy)` }), { "aria-label": `Clone ${name}` }),
          firewallButton("Delete", async () => {
            if (await confirmDialog(`Delete ${name}?`, "This removes the rule when pending changes are applied.", "Delete rule", true))
              action("delete-rule", { id: rule.id }, "Rule removal staged");
          }, { "aria-label": `Delete ${name}` }))));
    }).filter(Boolean);
    return card("Rules", firewallButton("New rule", () => editRule(), { class: "btn btn-primary btn-sm" }),
      h("p", { class: "muted small" }, "First match wins, top to bottom. Drag a rule by its grip, or type its new position."),
      data.legacyMedia && !data.mediaMigrated ? h("div", { class: "card-actions" },
        firewallButton("Preview media migration", previewMigration)) : null,
      rows.length ? h("div", { class: "table-wrap" }, h("table", { class: "rules-table" },
        h("thead", {}, h("tr", {}, ["#", "On", "Name", "From", "To", "App or port", "Action", "Log", "Actions"].map(label => h("th", { scope: "col" }, label)))),
        (body.append(...rows, h("tr", { class: "rules-fallback" }, h("td", { colspan: 9, class: "muted small" },
          "No rule matched: each network's access settings apply (Networks → Who can reach whom)."))), body)))
        : h("div", { class: "empty" }, "No firewall rules."));
  }

  function serviceList() {
    const list = h("ul", { class: "list firewall-service-list" }, data.services.map(service =>
      h("li", {}, h("div", {}, h("strong", {}, service.name), h("div", { class: "muted small mono" }, firewallEntries(service.entries)),
        h("div", { class: "muted small" }, (n => n ? `${n} rule${n === 1 ? "" : "s"}` : service.builtin ? "Built-in" : "Not used")(
          data.rules.filter(rule => rule.service.serviceId === service.id).length))),
        !service.builtin ? h("div", { class: "firewall-row-actions" },
          firewallButton("Edit", () => editService(service, draw), { "aria-label": `Edit ${service.name}` }),
          firewallButton("Delete", async () => {
            if (await confirmDialog(`Delete ${service.name}?`, "This removes it when pending changes are applied.", "Delete app or port", true))
              action("delete-service", { id: service.id }, "Removal staged");
          }, { "aria-label": `Delete ${service.name}` })) : null)));
    return card("Apps & ports", firewallButton("+ Add", () => editService(null, draw), { "aria-label": "+ Add an app or port" }), list);
  }

  function groupList() {
    const list = h("ul", { class: "list firewall-group-list" }, data.groups.map(group => {
      const members = data.devices.filter(device => (device.groups || []).includes(group.id)).length;
      const rules = data.rules.filter(rule => [rule.source, rule.destination]
        .some(endpoint => endpoint.type === "group" && endpoint.ids.includes(group.id))).length;
      return h("li", {}, h("div", {}, h("strong", {}, group.name),
        h("div", { class: "muted small" }, `${members} device${members === 1 ? "" : "s"} · ${rules} rule${rules === 1 ? "" : "s"}`,
          group.builtin ? " · Built-in" : "")),
        group.builtin ? null : h("div", { class: "firewall-row-actions" },
          firewallButton("Edit", () => editGroup(group), { "aria-label": `Edit group ${group.name}` }),
          firewallButton("Delete", async () => {
            if (await confirmDialog(`Delete ${group.name}?`, "The group is removed when you apply. Remove it from its devices and rules first.",
              "Delete group", true)) action("delete-group", { id: group.id }, "Group removal staged");
          }, { "aria-label": `Delete group ${group.name}` })));
    }));
    return card("Firewall groups", firewallButton("+ Add", () => editGroup(), { "aria-label": "Add firewall group" }),
      h("p", { class: "muted small" }, "Assign devices to groups in Devices. Use groups in a rule's From or To field."), list);
  }

  function editAddress(object, duplicate = false) {
    const name = h("input", { type: "text", maxlength: 100, value: object ? object.name + (duplicate ? " (copy)" : "") : "" });
    const description = h("input", { type: "text", maxlength: 500, value: object?.description || "" });
    const entries = h("textarea", { rows: 8, placeholder: "One IP address or CIDR per line" });
    entries.value = (object?.entries || []).join("\n");
    const error = h("div", { class: "alert alert-bad", role: "alert", hidden: true });
    modal({ title: object && !duplicate ? "Edit address object" : "New address object",
      body: h("div", { class: "grid" }, error, firewallField("Name", name),
        firewallField("Description (optional)", description), firewallField("IP addresses or CIDRs", entries),
        h("p", { class: "muted small" }, "Paste one IPv4 or IPv6 address or CIDR per line. Overlapping ranges and duplicates are combined.")),
      foot: close => [firewallButton("Save address object", async ev => {
        const button = ev.currentTarget; button.disabled = true;
        try {
          if (!name.value.trim() || !addressLines(entries.value).length) throw new Error("Enter a name and at least one IP address or CIDR.");
          await change("save-address", { address: { ...(object && !duplicate ? { id: object.id } : {}),
            name: name.value.trim(), description: description.value.trim(), entries: addressLines(entries.value) } }, "Address object staged");
          close(); draw();
        } catch (e) { error.textContent = e.message; error.hidden = false; button.disabled = false; }
      }, { class: "btn btn-primary" }), firewallButton("Cancel", close)] });
    name.focus();
  }
  function addressList() {
    const objects = data.addresses || [];
    return card("Address objects", firewallButton("+ Add", () => editAddress(), { "aria-label": "Add address object" }),
      h("p", { class: "muted small" }, "Reusable IP addresses and CIDRs, separate from device groups."),
      objects.length ? h("ul", { class: "list firewall-address-list" }, objects.map(object => {
        const rules = data.rules.filter(r => [r.source, r.destination].some(e => e.type === "addressObject" && e.ids.includes(object.id))).map(r => r.name);
        const forwards = data.addressForwardReferences?.[object.id] || [];
        const refs = [...rules, ...forwards];
        return h("li", {}, h("div", {}, h("strong", {}, object.name),
          h("div", { class: "muted small" }, object.description || ""),
          h("div", { class: "muted small mono" }, `${object.entries.length} entries · ${addressSummary({ type: "address", entries: object.entries }, objects)}`),
          h("div", { class: "muted small" }, refs.length ? "Used by: " + refs.join(", ") : "Not used")),
          h("div", { class: "firewall-row-actions" },
            firewallButton("Edit", () => editAddress(object), { "aria-label": `Edit address ${object.name}` }),
            firewallButton("Clone", () => editAddress(object, true), { "aria-label": `Clone address ${object.name}` }),
            firewallButton("Delete", async () => {
              if (await confirmDialog(`Delete ${object.name}?`, "Remove references from rules and port forwards first.", "Delete address object", true))
                action("delete-address", { id: object.id }, "Address object removal staged");
            }, { "aria-label": `Delete address ${object.name}` })));
      })) : h("div", { class: "empty" }, "No address objects."));
  }

  function draw() {
    if (advanced && focus) root.replaceChildren(deviceSummary(), ruleTable());
    else if (advanced) root.replaceChildren(h("div", { class: "grid firewall-advanced" }, ruleTable(),
      h("div", { class: "grid" }, serviceList(), groupList(), addressList())));
    else if (focus) root.replaceChildren(quickRule(), deviceSummary());
    else root.replaceChildren(quickRule(), reachCards(), addressList());
  }
  draw();
}

/* Firewall → App discovery. Two ways apps find things on other networks:
   - the discovery relay (pkgs/discovery_relay.py): it answers an app's "where is my server?"
     broadcast for servers the rules above already let that device reach. Built-in apps come
     from pkgs/discovery-relay.json; admins can add their own;
   - mDNS reflection (avahi): printers, AirPlay, Chromecast, between the ticked networks. */
const discoveryEmptyApp = () => ({ name: "", help: "", port: "", questions: [""], servers: [{ port: 8080, scheme: "http" }],
  info: { path: "/", id: "Id", name: "Name" }, reply: { Address: "{url}", Id: "{id}", Name: "{name}" } });

function viewDiscovery(root) {
  root.replaceChildren(h("div", { class: "loading" }, "Loading app discovery…"));
  let data;
  const load = () => api("discovery-relay").then(result => { data = result; draw(); })
    .catch(error => root.replaceChildren(h("div", { class: "alert alert-bad" }, error.message)));
  const send = async (body, message) => {
    data = await api("discovery-relay-set", JSON.stringify(body));
    refreshPending();
    toast(message);
  };
  const save = async (body, message) => {
    try { await send(body, message); } catch (error) { toast(error.message, true); }
    draw();
  };
  const sameSettings = (a, b) => a.enabled === b.enabled && (!a.enabled || firewallFingerprint(a.networks) === firewallFingerprint(b.networks));
  const label = name => data.networks.find(n => n.name === name)?.label || name;
  const who = a => a.clients === null
    ? `everyone on ${label(a.network)}${a.except.length ? ` except ${a.except.length} blocked` : ""}`
    : a.clientNames.join(", ");
  const checkboxes = (legend, items) => h("fieldset", { class: "discovery-networks" }, h("legend", {}, legend), items);

  function appCard(app) {
    const found = data.announcements.filter(a => a.service === app.id);
    const usable = new Set(found.map(a => a.network));
    const pending = !sameSettings(app, app.applied);
    const ports = app.servers.map(p => p.port).join(" or ");
    const toggle = h("input", { type: "checkbox", checked: app.enabled, "aria-label": `Help apps find ${app.name}`,
      onchange: event => {
        const on = event.currentTarget.checked;
        // Turning it on with nothing picked: start with the networks a rule already serves
        const networks = on && !app.networks.length ? data.networks.map(n => n.name).filter(n => usable.has(n)) : app.networks;
        if (on && !networks.length) {
          event.currentTarget.checked = false;
          toast(`Pick a network first. No firewall rule lets a device reach a ${app.name} server on another network yet.`, true);
          return;
        }
        save({ service: app.id, enabled: on, networks }, `${app.name} discovery ${on ? "on" : "off"} · apply to activate`);
      } });
    const picker = checkboxes("Answer on these networks", data.networks.map(network => h("label", { class: "discovery-network" },
      h("input", { type: "checkbox", checked: app.networks.includes(network.name),
        "aria-label": `${app.name} on ${network.label}${usable.has(network.name) ? "" : " (no rule yet)"}`,
        onchange: event => {
          const networks = data.networks.map(n => n.name).filter(n => n === network.name
            ? event.currentTarget.checked : app.networks.includes(n));
          save({ service: app.id, enabled: app.enabled && networks.length > 0, networks },
            app.enabled && !networks.length ? `${app.name} discovery off (no networks left)` : "Networks staged");
        } }),
      h("span", {}, network.label),
      h("span", { class: "muted small" }, usable.has(network.name) ? "" : " · no rule yet"))));
    const chosen = found.filter(a => app.networks.includes(a.network));
    const preview = chosen.length
      ? h("ul", { class: "list discovery-preview" }, chosen.map(a => h("li", {},
          h("strong", {}, `${a.serverName || a.server}`), h("span", { class: "muted mono small" }, ` ${a.server}:${a.port}`),
          h("div", { class: "small" }, `Told to ${who(a)}`),
          h("div", { class: "muted small" }, `Because of rule “${a.rule}”`))))
      : h("p", { class: "muted small" }, found.length
          ? "Pick a network above to see what it would announce."
          : `No firewall rule lets a device reach a ${app.name} server on another network. Add an Allow rule to the server (a device, group or single address) on TCP ${ports} first.`);
    return h("section", { class: "card discovery-card" },
      h("div", { class: "toolbar" },
        h("label", { class: "switch" }, toggle, h("strong", {}, `Help apps find ${app.name}`)),
        app.custom ? h("span", { class: "badge" }, "Custom") : null,
        pending ? h("span", { class: "badge new" }, "Pending apply") : null,
        h("span", { class: "spacer" }),
        h("span", { class: "muted small mono" }, `UDP ${app.port}`),
        app.custom ? h("div", { class: "firewall-row-actions" },
          firewallButton("Edit", () => editApp(app), { "aria-label": `Edit ${app.name}` }),
          firewallButton("Delete", async () => {
            if (await confirmDialog(`Delete ${app.name}?`, "HeliOS stops answering for it when you apply.", "Delete app", true))
              save({ operation: "delete-app", id: app.id }, "App removal staged");
          }, { "aria-label": `Delete ${app.name}` })) : null),
      h("div", { class: "card-body grid" },
        app.help ? h("p", { class: "muted small" }, app.help) : null,
        picker,
        h("div", {}, h("h3", {}, app.enabled ? "What HeliOS announces" : "What HeliOS would announce"), preview)));
  }

  // The form for an admin's own app: the same fields as a built-in catalog entry
  function editApp(app) {
    const value = app || discoveryEmptyApp();
    const input = (v, attrs = {}) => h("input", { type: "text", value: v ?? "", ...attrs });
    const name = input(value.name, { maxlength: 60 });
    const help = input(value.help, { maxlength: 200 });
    const port = input(value.port, { inputmode: "numeric", class: "mono", placeholder: "e.g. 7359" });
    const questions = h("textarea", { rows: 2, class: "mono", placeholder: "Who is MyServer?" });
    questions.value = value.questions.join("\n");
    const servers = input(value.servers.map(p => `${p.port} ${p.scheme}`).join(", "), { class: "mono", placeholder: "8096 http, 8920 https" });
    const path = input(value.info.path, { class: "mono", placeholder: "/System/Info/Public" });
    const idField = input(value.info.id, { class: "mono" });
    const nameField = input(value.info.name, { class: "mono" });
    const reply = h("textarea", { rows: 5, class: "mono" });
    reply.value = JSON.stringify(value.reply, null, 2);
    const error = h("div", { class: "alert alert-bad", role: "alert", hidden: true });
    const parse = () => {
      const list = servers.value.split(",").map(part => part.trim()).filter(Boolean).map(part => {
        const [p, scheme = "http"] = part.split(/\s+/);
        if (!/^\d+$/.test(p) || !["http", "https"].includes(scheme)) throw new Error("Server ports: like “8096 http, 8920 https”.");
        return { port: Number(p), scheme };
      });
      let template;
      try { template = JSON.parse(reply.value); } catch { throw new Error("Reply: enter a JSON object."); }
      if (!template || typeof template !== "object" || Array.isArray(template)) throw new Error("Reply: enter a JSON object.");
      if (!/^\d+$/.test(port.value.trim())) throw new Error("UDP port: a number.");
      return { ...(app ? { id: app.id } : {}), name: name.value.trim(), help: help.value.trim(), port: Number(port.value.trim()),
        questions: questions.value.split(/\r?\n/).filter(line => line !== ""), servers: list,
        info: { ...(value.info.unless ? { unless: value.info.unless } : {}), path: path.value.trim(), id: idField.value.trim(), name: nameField.value.trim() },
        reply: template };
    };
    modal({ title: app ? `Edit ${app.name}` : "New discovery app", wide: true,
      body: h("div", { class: "grid" }, error,
        h("p", { class: "muted small" }, "For an app that finds its server by broadcasting a fixed question on UDP and expects a JSON answer. ",
          "HeliOS reads the server's ID and name from a JSON page on the server, and answers only devices a firewall rule lets reach that server on one of its ports."),
        h("div", { class: "grid g-2" }, firewallField("Name", name), firewallField("Description (optional)", help)),
        h("div", { class: "grid g-2" }, firewallField("UDP port the app asks on", port), firewallField("Server ports, in order", servers)),
        firewallField("Questions (exactly as the app sends them, one per line)", questions),
        h("div", { class: "grid g-2" }, firewallField("Info page on the server", path),
          h("div", { class: "grid g-2" }, firewallField("Field with the server ID", idField), firewallField("Field with the server name", nameField))),
        firewallField("Reply ({url}, {id} and {name} are filled in)", reply)),
      foot: close => [firewallButton(app ? "Save app" : "Add app", async ev => {
        const button = ev.currentTarget; button.disabled = true;
        try {
          await send({ operation: "save-app", app: parse() }, app ? "App staged" : "App added · turn it on and pick networks");
          close(); draw();
        } catch (e) { error.textContent = e.message; error.hidden = false; button.disabled = false; }
      }, { class: "btn btn-primary" }), firewallButton("Cancel", close)] });
    name.focus();
  }

  function mdnsCard() {
    const m = data.mdns;
    const pending = m.enabled !== m.applied || m.networks.some(n => n.on !== n.applied);
    const ticked = m.networks.filter(n => n.on).map(n => n.name);
    return h("section", { class: "card discovery-card" },
      h("div", { class: "toolbar" },
        h("label", { class: "switch" }, h("input", { type: "checkbox", checked: m.enabled, "aria-label": "mDNS reflection",
          onchange: event => save({ operation: "mdns", enabled: event.currentTarget.checked },
            `mDNS reflection ${event.currentTarget.checked ? "on" : "off"} · apply to activate`) }),
          h("strong", {}, "mDNS reflection")),
        h("span", { class: "badge" }, "Built in"),
        pending ? h("span", { class: "badge new" }, "Pending apply") : null,
        h("span", { class: "spacer" }),
        h("span", { class: "muted small mono" }, "UDP 5353")),
      h("div", { class: "card-body grid" },
        h("p", { class: "muted small" }, "Printers, AirPlay, Chromecast and other devices that announce themselves with mDNS (Bonjour) can be found from every ticked network."),
        checkboxes("Share between these networks", m.networks.map(network => h("label", { class: "discovery-network" },
          h("input", { type: "checkbox", checked: network.on, "aria-label": `mDNS on ${network.label}`,
            onchange: event => save({ operation: "mdns", enabled: m.enabled,
              networks: event.currentTarget.checked ? [...ticked, network.name] : ticked.filter(n => n !== network.name) }, "mDNS networks staged") }),
          h("span", {}, network.label)))),
        !m.enabled ? h("p", { class: "small" }, "Off on every network. The ticks are kept for when you turn it back on.") : null,
        h("p", { class: "muted small" }, "Unlike the apps above, this isn't limited by your rules: every device on a ticked network sees the names of the others, even where a rule doesn't let it connect. It doesn't open any ports. Turning it off also hides the router's shared printers from other networks. The same setting is each network's “mDNS” access under Networks.")));
  }

  function draw() {
    root.replaceChildren(
      h("div", { class: "alert alert-info small" },
        "Some apps find their server by asking every device on the network. HeliOS keeps networks apart, so a TV on one never hears a server on another. ",
        "Turn an app on and HeliOS answers for the servers your firewall rules already let that device reach. It never opens access by itself."),
      ...data.services.map(appCard),
      h("div", { class: "card-actions" }, firewallButton("Add custom app", () => editApp(), { class: "btn btn-secondary" })),
      mdnsCard(),
      card("What it doesn't do", null, h("ul", { class: "small" },
        h("li", {}, "An app that saved an old server address keeps using it: remove the server in the app, then search again."),
        h("li", {}, "SSDP and DLNA (Plex, Sonos, smart-TV remotes) aren't relayed between networks yet. Plex apps usually find servers through your Plex account instead."),
        h("li", {}, "Rules to a whole network or “any” name no particular server, so nothing is announced for them."))));
  }
  load();
}
