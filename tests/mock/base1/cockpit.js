/* Test double for Cockpit's cockpit.js: answers helios-ctl calls with realistic,
   stateful fictional demo data so the pages can be rendered and screenshotted offline.
   All MACs, credentials and device identities are synthetic; WAN IPs are documentation ranges. */
(function () {
  const T = () => Date.now() / 1000;
  const now0 = T();
  const devices = [
    { mac: "02:de:00:00:00:01", name: "titan", vlan: "trusted", ip: "10.200.0.10", profile: "admin", blocked: false, media: false, notes: "Home server", mediaServer: { tcp: [8096, 8920], udp: [], networks: ["family"] } },
    { mac: "02:de:00:00:00:02", name: "oberon", vlan: "trusted", ip: "10.200.0.11", profile: "admin", blocked: false, media: false, notes: "Music server", mediaServer: { tcp: [4533], udp: [], networks: [] } },
    { mac: "02:de:00:00:00:03", name: "mars", vlan: "trusted", ip: "10.200.0.20", profile: "admin", blocked: false, media: false, notes: "Desktop" },
    { mac: "02:de:00:00:00:04", name: "venus", vlan: "trusted", ip: "10.200.0.21", profile: "admin", blocked: false, media: false, notes: "Laptop" },
    { mac: "02:de:00:00:00:05", name: "mercury", vlan: "family", ip: "10.201.0.20", profile: "admin", blocked: false, media: false, notes: "Phone" },
    { mac: "02:de:00:00:00:06", name: "europa", vlan: "family", ip: "10.201.0.21", profile: "adult", blocked: false, media: false, notes: "Family phone" },
    { mac: "02:de:00:00:00:07", name: "ceres", vlan: "family", ip: "10.201.0.22", profile: "kid", blocked: false, media: false, notes: "Kid's gaming PC" },
    { mac: "02:de:00:00:00:08", name: "vesta", vlan: "family", ip: "10.201.0.23", profile: "kid", blocked: true, media: false, notes: "Kid's phone" },
    { mac: "02:de:00:00:00:09", name: "ganymede", vlan: "family", ip: "10.201.0.24", profile: "adult", blocked: false, media: false, notes: "Xbox Series X" },
    { mac: "02:de:00:00:00:0a", name: "pluto", vlan: "iot", ip: "10.202.0.20", profile: "default", blocked: false, media: true, groups: ["tv"], notes: "Living-room TV" },
    { mac: "02:de:00:00:00:0b", name: "charon", vlan: "iot", ip: "10.202.0.21", profile: "default", blocked: false, media: true, groups: ["tv"], notes: "Streaming stick" },
    { mac: "02:de:00:00:00:0c", name: "haumea", vlan: "iot", ip: "10.202.0.22", profile: "default", blocked: false, media: false, notes: "Robot vacuum" },
    { mac: "02:de:00:00:00:0d", name: "quaoar", vlan: "iot", ip: "10.202.0.23", profile: "default", blocked: false, media: false, notes: "Smart plug" },
    { mac: "02:de:00:00:00:0e", name: "jupiter", vlan: "mgmt", ip: "10.204.0.2", profile: "admin", blocked: false, media: false, notes: "Managed switch" },
    { mac: "02:de:00:00:00:0f", name: "io", vlan: "mgmt", ip: "10.204.0.3", profile: "admin", blocked: false, media: false, notes: "Wi-Fi access point" },
  ];
  let committed = JSON.parse(JSON.stringify(devices));
  const unknown = [
    { mac: "02:de:00:00:00:10", hostname: "Demo-Tablet", vlan: "family", ip: "10.201.0.117", ipv6: ["fe80::101"], vendor: "Samsung Electronics Co.,Ltd" },
    { mac: "02:de:00:00:00:11", hostname: "DEMO_SENSOR_01", vlan: "iot", ip: "10.202.0.104", vendor: "Espressif Inc." },
    { mac: "02:de:00:00:00:12", hostname: "DEMO-DESKTOP", vlan: "strict", ip: "10.203.0.100", vendor: "Realtek Semiconductor" },
    // No hostname: the maker is the only clue
    { mac: "02:de:00:00:00:13", hostname: "", vlan: "family", ip: "10.201.0.122", vendor: "Amazon Technologies Inc." },
    // Randomised (private) Wi-Fi address: no maker to look up
    { mac: "02:de:00:00:00:14", hostname: "", vlan: "family", ip: "10.201.0.121", private: true },
  ];
  const offline = new Set(["mars", "venus"]);
  const T0 = Date.now() / 1000;
  // Services (pkgs/services.json): site.nix defaults + overrides; tabs follow the *applied* state
  const SCAT = (() => { const x = new XMLHttpRequest(); x.open("GET", "../services.json", false); x.send(); return JSON.parse(x.responseText); })();
  const SVC_DEFAULTS = { notifications: true, vulnScan: true, printing: true, remote: true, logwatch: false, gate: false };
  let svcOver = {}, svcOver0 = {};
  let restrictUnnamed = false, restrictUnnamed0 = false;
  let maint = { rebootWindow: { enabled: false, days: ["sun"], time: "04:00" } }, maint0 = JSON.parse(JSON.stringify(maint));
  const defaultReboot = { needed: true, reason: "kernel", level: "warn", running: "6.12.93", installed: "6.12.95",
    message: "Kernel 6.12.95 is installed; the router still runs 6.12.93. The kernel modules also changed. Early-boot files also changed (initrd)." };
  let reboot = defaultReboot;
  let account = { totp: false, pending: null };
  let gate = { synced: false, enforced: false, passkeys: [], totp: false };
  let gateName = { applied: { domain: null, dnsProvider: null, acmeEmail: null }, saved: { domain: null, dnsProvider: null, acmeEmail: null } };
  // Log AI: models added from a link, the Hugging Face token, the daily summaries
  let lwUserModels = [{ file: "Example-2B-Q5_K_M.gguf", name: "Example 2B", source: "hf", url: "https://huggingface.co/example-org/Example-2B-GGUF/resolve/main/Example-2B-Q5_K_M.gguf",
    repo: "example-org/Example-2B-GGUF", rev: "main", page: "https://huggingface.co/example-org/Example-2B-GGUF", sha256: "3f".repeat(32), verified: true, verifiedBy: "source",
    license: "apache-2.0", bytes: 1488355328, added: 1796200000, architecture: "qwen35", sizeLabel: "2B", params: 2010000000, quant: "Q5_K_M", contextLength: 262144,
    thinking: "switch", sampling: { temp: 0.6, top_p: 0.95, top_k: 20 }, ramMB: 2304 }], lwHfToken = false, lwDigestRan = 0, lwFeedback = {};
  let lwState = {}, lwState0 = {}, lwFiles = { "model.gguf": 1107409472 }, lwDl = null,
    lwPaused = { since: T0 - 3600, until: T0 + 5 * 3600, reason: "CPU pressure 52%" };
  // Flare mutes (helios-ctl logwatch-mutes): the user's own, the defaults switched off, and
  // what logwatch's seen.tsv remembers (made-up lines)
  let lwMutes = [], lwOff = [], lwMuteN = 0;
  const lwSeen = [
    { hash: "6a1f0c3e9b2d4f81", state: "flare", severity: "watch", lastSeen: T0 - 1500, summary: null,
      pattern: "kea-dhcp#-server.service: Failed to start Kea DHCPv# Server." },
    { hash: "2c7e5d90a4b13f66", state: "warm", severity: "high", lastSeen: T0 - 4200, summary: "The family DNS filter can't reach its upstream resolver.",
      pattern: "adguardhome-family.service: [error] dnsproxy: upstream https://dns.example.com/dns-query failed to exchange: i/o timeout" },
    { hash: "e04b7719c25a8d3f", state: "flare", severity: "severe", lastSeen: T0 - 86400, summary: null,
      pattern: "kernel: Out of memory: Killed process # (llama-server) total-vm:#kB" },
    { hash: "91d3b6a0f7c2e458", state: "aurora", severity: "medium", lastSeen: T0 - 9000, summary: "A USB device <b>keeps</b> failing to enumerate.",
      pattern: "kernel: usb #-#: device <b>not</b> accepting address #, error -#" },
  ];
  // The router's time zone: UTC until set (applies after Apply; the demo shows it at once)
  let tzSaved = null;
  const tzOut = () => ({ applied: tzSaved || "UTC", site: null, saved: tzSaved, now: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", timeZone: tzSaved || "UTC" }) + " " + (tzSaved ? "" : "UTC") });
  const LWC0 = () => { const x = new XMLHttpRequest(); x.open("GET", "../logwatch-models.json", false); x.send(); return JSON.parse(x.responseText); };
  const lwMuteCat = () => { const x = new XMLHttpRequest(); x.open("GET", "../logwatch-mutes.json", false); x.send(); return JSON.parse(x.responseText); };
  const svcOn = (id, over = svcOver) => (over[id] ?? SVC_DEFAULTS[id]);
  // Printing (docs: modules/pioneer.nix). Live CUPS state is faked; the config part is state like the rest.
  const PRN_CAT = {
    "canon-ufr2": { label: "Canon UFR II 6.20", desc: "Supported imageRUNNER and imageCLASS models." },
    "canon-ufr2lt": { label: "Canon UFR II LT 5.10", desc: "Supported LBP models, including the LBP6030w." },
    gutenprint: { label: "Gutenprint", desc: "Hundreds of inkjets and photo printers: Canon, Epson, HP, Lexmark and more." },
    hplip: { label: "HP (HPLIP)", desc: "HP inkjets and LaserJets that don't print driverless." }, brlaser: { label: "Brother lasers", desc: "Brother monochrome laser printers (HL-, DCP-, MFC- series)." },
    foo2zjs: { label: "foo2zjs", desc: "ZjStream and similar lasers: older HP LaserJet, Minolta, Samsung, Oki, Xerox." }, splix: { label: "SpliX", desc: "Samsung and Xerox SPL laser printers." },
    "epson-escpr": { label: "Epson ESC/P-R", desc: "Most Epson inkjets." }, "epson-escpr2": { label: "Epson ESC/P-R 2", desc: "Newer Epson inkjets and EcoTank models." } };
  let printing = { drivers: [], printers: [{ name: "den-inkjet", description: "Den inkjet", location: "Den", deviceUri: "ipp://10.201.0.50/ipp/print", model: "everywhere", default: true }] };
  let printing0 = JSON.parse(JSON.stringify(printing)), printLive = { "den-inkjet": "printing" }, printJobs = [{ id: "den-inkjet-7", printer: "den-inkjet", user: "europa", size: 1048576, submitted: "today 10:05", status: "Sending data to printer.", alerts: ["job-printing"] }],
    printFailed = [{ id: "den-inkjet-5", printer: "den-inkjet", user: "titan", size: 204800, submitted: "yesterday 18:42", status: "Unable to open print file: Permission denied", alerts: ["aborted-by-system"] }];
  const PRN_FOUND = [{ uri: "usb://Brother/HL-L2350DW%20series?serial=DEMO-0001", kind: "direct", label: "Brother HL-L2350DW series", driverless: false },
    { uri: "ipp://10.201.0.50/ipp/print", kind: "network", label: "10.201.0.50 ipp print", driverless: true },
    { uri: "ipps://Canon%20TS5300._ipps._tcp.local/", kind: "network", label: "Canon TS5300._ipps._tcp.local", driverless: true }];
  const PRN_MODELS = [["drv:///brlaser.drv/brl2350.ppd", "Brother HL-L2350DW series, using brlaser v6"], ["gutenprint.5.3://bjc-PIXMA-iP4200/expert", "Canon PIXMA iP4200 - CUPS+Gutenprint v5.3.5"],
    ["drv:///sample.drv/generic.ppd", "Generic PostScript Printer"], ["drv:///sample.drv/laserjet.ppd", "HP LaserJet Series PCL 4/5"]];
  let upnpMaps = [
    { proto: "UDP", ext_port: 3074, ip: "10.201.0.24", int_port: 3074, expires: T0 + 2900, desc: "Xbox Live" },
    { proto: "UDP", ext_port: 88, ip: "10.201.0.24", int_port: 88, expires: T0 + 2900, desc: "Xbox Live" },
    { proto: "TCP", ext_port: 27036, ip: "10.201.0.22", int_port: 27036, expires: null, desc: "Steam" },
    { proto: "TCP", ext_port: 8443, ip: "10.201.0.117", int_port: 8443, expires: null, desc: "IPCam remote view" }];
  let qos = { enabled: true, down: "500mbit", up: "50mbit", algorithm: "cake", link: "docsis", overhead: 38, mpu: 84, atm: false,
    fairness: "device", priority: "diffserv3", ackFilter: true, rtt: "internet", wash: true }, upnp = { enabled: true }, qos0 = { ...qos }, upnp0 = { ...upnp };
  let apply = {};
  // helios-ctl update: the locked HeliOS, and what a check finds
  const UPDATE_TO = { rev: "9d3b7a1c0e2f4a6b8d0c1e3f5a7b9c1d3e5f7a90", date: Math.floor(T0) - 86400 };
  const UPDATE_ENTRIES = [
    { release: "Unreleased", section: "Added", text: "`helios-ctl update` and an Install update button: HeliOS updates get the same two-minute confirm-or-rollback window as Apply." },
    { release: "Unreleased", section: "Fixed", text: "miniupnpd waits longer for the network on slow boots." },
    { release: "Unreleased", section: "Security", text: "Heliopause checks source addresses before connection tracking." }];
  let heliosUpdate = { current: { rev: "4f1c2e98b7a6d5c4e3f2a1b0c9d8e7f6a5b4c3d2", date: Math.floor(T0) - 86400 * 20 }, available: null, checked: null, entries: [] };
  // A NixOS release whose support ends in 40 days, and the next one
  const dayFrom = n => new Date((T0 + n * 86400) * 1000).toISOString().slice(0, 10);
  let nixos = { current: "26.05", reason: null, eol: dayFrom(40), daysLeft: 40, support: "soon", blocked: false,
    target: { release: "26.11", eol: dayFrom(220), checked: false } };
  const releaseStep = (state, message, then, ms = 2500) => {
    apply = { ...apply, state, message };
    if (then) setTimeout(() => { apply = { ...apply, ...then }; }, ms);
    return { ok: true, state };
  };
  // Roles + default networks: the real pkgs/networks.json (demo.sh serves it next to the page)
  const CAT = (() => { const x = new XMLHttpRequest(); x.open("GET", "../networks.json", false); x.send(); return JSON.parse(x.responseText); })();
  let networks = CAT.defaults.map((n, i) => ({ ...n, prefix: "10." + (200 + i) + ".0" })), networks0 = JSON.parse(JSON.stringify(networks));
  const firewallCatalog = (() => { const x = new XMLHttpRequest(); x.open("GET", "../firewall-catalog.json", false); x.send(); return JSON.parse(x.responseText); })();
  const selector = (type, id) => ({ type, ids: id ? [id] : [] });
  let firewallDraft = { services: [], groups: [], addresses: [], portForwards: [], rules: [
    { id: "media-access", name: "Allow Jellyfin", action: "allow", enabled: true, log: false,
      source: selector("group", "tv"), destination: selector("device", devices[0].mac), service: { type: "serviceObject", serviceId: "jellyfin" } },
    { id: "iot-egress", name: "Block IoT egress", action: "block", enabled: true, log: false,
      source: selector("network", "iot"), destination: selector("wan"), service: { type: "any" } },
  ] };
  // Discovery relay (Firewall → App discovery): a simplified preview of helios-ctl's table
  // (Allow rules naming a device or group on the service's ports; first match isn't modelled)
  const discoveryCatalog = (() => { const x = new XMLHttpRequest(); x.open("GET", "../discovery-relay.json", false); x.send(); return JSON.parse(x.responseText).services; })();
  let discovery = Object.fromEntries(discoveryCatalog.map(s => [s.id, { enabled: false, networks: [] }])), discovery0 = structuredClone(discovery);
  let discoveryApps = [], discoveryApps0 = [], mdnsOn = true, mdnsOn0 = true, discoveryNextId = 0;
  const discoveryAll = () => [...discoveryCatalog, ...discoveryApps.map(app => ({ ...app, custom: true }))];
  function discoveryView() {
    const rulesNets = networks.filter(n => n.role !== "mgmt");
    const named = devices.filter(d => d.ip);
    const pick = endpoint => endpoint.type === "device" ? named.filter(d => endpoint.ids.includes(d.mac))
      : endpoint.type === "group" ? named.filter(d => (d.groups || []).some(g => endpoint.ids.includes(g))) : [];
    const covers = (rule, port) => rule.service.type === "any" || (rule.service.type === "custom" ? rule.service.entries
      : forwardServices().find(s => s.id === rule.service.serviceId)?.entries || []).some(e => e.proto !== "udp"
        && Number(e.ports.split("-")[0]) <= port && port <= Number(e.ports.split("-").pop()));
    const announcements = discoveryAll().flatMap(service => firewallDraft.rules.filter(r => r.enabled && r.action === "allow").flatMap(rule => {
      const port = service.servers.map(p => p.port).find(p => covers(rule, p));
      if (!port) return [];
      return pick(rule.destination).flatMap(server => rulesNets.filter(n => n.name !== server.vlan).flatMap(net => {
        const src = rule.source;
        const clients = src.type === "any" || (src.type === "network" && src.ids.includes(net.name)) ? null : pick(src).filter(d => d.vlan === net.name);
        if (clients && !clients.length) return [];
        return [{ service: service.id, network: net.name, server: server.ip, serverName: server.name, serverNetwork: server.vlan, port, rule: rule.name,
          clients: clients && clients.map(d => d.ip), clientNames: clients && clients.map(d => d.name), except: [] }];
      }));
    }));
    const mdnsOf = list => Object.fromEntries(list.map(n => [n.name, !!access(n).mdns]));
    const applied = mdnsOf(networks0);
    return { ok: true, networks: rulesNets.map(n => ({ name: n.name, label: n.label })), announcements, reservedPorts: [1900, 5353],
      services: discoveryAll().map(s => ({ ...s, help: s.help || "", custom: !!s.custom,
        ...(discovery[s.id] || { enabled: false, networks: [] }), applied: discovery0[s.id] || { enabled: false, networks: [] } })),
      mdns: { enabled: mdnsOn, applied: mdnsOn0, networks: rulesNets.map(n => ({ name: n.name, label: n.label, on: !!access(n).mdns, applied: applied[n.name] ?? false })) } };
  }
  function editDiscovery({ operation = "settings", service, enabled, networks: chosen, app, id }) {
    const fail = error => ({ ok: false, error });
    if (operation === "save-app") {
      if (!app.name || !(app.port > 1024) || [1900, 5353].includes(app.port)) return fail("discovery app: check the name and UDP port (1025–65535, not one the router uses)");
      if (!app.questions.length) return fail("questions: 1–4 different texts");
      const taken = discoveryAll().filter(other => other.id !== app.id && other.port === app.port).flatMap(other => other.questions);
      const clash = app.questions.find(q => taken.includes(q));
      if (clash) return fail(`another app already answers ${JSON.stringify(clash)} on UDP ${app.port}`);
      if (app.id) { const i = discoveryApps.findIndex(x => x.id === app.id); if (i < 0) return fail("no custom discovery app with that ID"); discoveryApps[i] = app; }
      else { discoveryApps.push({ ...app, id: `app-${++discoveryNextId}` }); }
      return discoveryView();
    }
    if (operation === "delete-app") { discoveryApps = discoveryApps.filter(x => x.id !== id); delete discovery[id]; return discoveryView(); }
    if (operation === "mdns") {
      mdnsOn = enabled ?? mdnsOn;
      if (chosen) for (const n of networks) if (n.role !== "mgmt") n.access = { ...(n.access || {}), mdns: chosen.includes(n.name) };
      return discoveryView();
    }
    if (!discoveryAll().some(s => s.id === service)) return fail("unknown discovery app");
    const current = discovery[service] || { enabled: false, networks: [] };
    const next = { enabled: enabled ?? current.enabled, networks: chosen ?? current.networks };
    if (next.enabled && !next.networks.length) return fail("choose at least one network for discovery");
    discovery[service] = next;
    return discoveryView();
  }
  let firewallApplied = structuredClone(firewallDraft);
  let firewallActive = firewallApplied, firewallRevision = 0, firewallNextId = 0;
  const firewallGroups = () => [...firewallCatalog.groups, ...firewallDraft.groups];
  const forwardServices = () => [...firewallCatalog.services, ...firewallDraft.services];
  const forwardDevices = () => devices.flatMap(d => {
    const network = networks.find(n => n.name === d.vlan && n.role !== "mgmt");
    return d.ip && network ? [{ mac: d.mac, name: d.name, ip: d.ip, label: network.label, admin: access(network).admin }] : [];
  });
  function forwardMappings(f) {
    const d = forwardDevices().find(d => d.mac === f.device);
    const entries = f.service.type === "custom" ? f.service.entries :
      forwardServices().find(s => s.id === f.service.serviceId)?.entries;
    return (entries || []).flatMap(e => (e.proto === "both" ? ["tcp", "udp"] : [e.proto]).map(proto =>
      ({ proto, publicPort: f.externalPort ?? Number(e.ports), devicePort: Number(e.ports), ip: d?.ip })));
  }
  function forwardConflict() {
    for (const f of firewallDraft.portForwards.filter(f => f.enabled)) {
      const lease = upnpMaps.find(lease => forwardMappings(f).some(m => m.publicPort === lease.ext_port));
      if (lease) return { error: `UPnP lease ${lease.proto} ${lease.ext_port} to ${lease.ip}:${lease.int_port} holds the public port for ${f.name}`, lease };
    }
    return null;
  }
  function portForwardsView() {
    return { ok: true, revision: firewallRevision, addresses: firewallDraft.addresses, services: forwardServices(), devices: forwardDevices(), conflict: forwardConflict(),
      forwards: firewallDraft.portForwards.map(f => ({ ...f, mappings: forwardMappings(f),
        pending: JSON.stringify(f) !== JSON.stringify(firewallActive.portForwards.find(a => a.id === f.id)) })) };
  }
  function editPortForward({ revision, operation, forward, id }) {
    const fail = error => ({ ok: false, error });
    if (["running", "confirm"].includes(apply.state)) return fail("Finish applying changes before editing port forwards.");
    if (revision !== firewallRevision) return fail("Port forward settings changed. Reload before editing.");
    const list = firewallDraft.portForwards;
    if (operation === "save") {
      const { name, device, service, externalPort, enabled, confirmAdmin } = forward;
      const target = forwardDevices().find(d => d.mac === device);
      if (!target || !name.trim()) return fail("Enter a name and choose a reserved device.");
      if (target.admin && !confirmAdmin) return fail("Confirm forwarding to this admin device.");
      if (forward.id && !list.some(f => f.id === forward.id)) return fail("No such forward.");
      id = forward.id || `port-forward-${++firewallNextId}`;
      const item = { id, name: name.trim(), device, service, enabled };
      if (externalPort != null) item.externalPort = externalPort;
      if (confirmAdmin) item.confirmAdmin = true;
      if (forward.source) item.source = structuredClone(forward.source);
      const mappings = forwardMappings(item);
      if (!mappings.length || mappings.some(m => !Number.isInteger(m.devicePort) || m.devicePort < 1 || m.devicePort > 65535))
        return fail("Choose individual device ports from 1 to 65535.");
      if (externalPort != null && (new Set(mappings.map(m => m.devicePort)).size !== 1 ||
          !Number.isInteger(externalPort) || externalPort < 1 || externalPort > 65535))
        return fail("A custom public port requires a single device port.");
      const ports = mappings.map(m => m.publicPort);
      const reserved = [68, 546, 41641];
      if (svcOn("remote")) {
        const { wireguard, openvpn } = remote.ingress;
        if (wireguard.enabled) reserved.push(wireguard.port);
        if (openvpn.enabled) reserved.push(openvpn.port);
      }
      if (ports.some(port => reserved.includes(port))) return fail("That public port is reserved by the router or Remote access.");
      const other = list.find(f => f.id !== id && f.enabled && forwardMappings(f).some(m => ports.includes(m.publicPort)));
      if (enabled && other) return fail(`That public port is already used by ${other.name}.`);
      const index = list.findIndex(f => f.id === id);
      if (index < 0) list.push(item); else list[index] = item;
    } else if (operation === "delete") {
      if (!list.some(f => f.id === id)) return fail("No such forward.");
      firewallDraft.portForwards = list.filter(f => f.id !== id);
    } else return fail("Unknown port forward operation.");
    firewallRevision++;
    return portForwardsView();
  }
  function firewallView() {
    return { revision: firewallRevision, groups: firewallGroups(), addresses: firewallDraft.addresses,
      appliedAddresses: firewallActive.addresses,
      addressForwardReferences: Object.fromEntries(firewallDraft.addresses.map(o => [o.id, firewallDraft.portForwards.filter(f => f.source?.ids.includes(o.id)).map(f => f.name)])), networks: networks.map(netView),
      devices: devices.filter(d => d.ip).map(d => ({ mac: d.mac, name: d.name, vlan: d.vlan, groups: d.groups || [] })),
      rules: firewallDraft.rules, services: [...firewallCatalog.services, ...firewallDraft.services],
      appliedRules: firewallActive.rules, appliedServices: [...firewallCatalog.services, ...firewallActive.services] };
  }
  function editFirewall({ revision, operation, rule, service, group, address, id, ids }) {
    const fail = error => ({ ok: false, error });
    if (["running", "confirm"].includes(apply.state)) return fail("Finish applying changes before editing the firewall.");
    if (revision !== firewallRevision) return fail("Firewall settings changed. Reopen this page to reload the latest changes.");
    const { rules, services, groups, addresses } = firewallDraft;
    switch (operation) {
      case "save-address": {
        const name = address.name.trim(), entries = [...new Set(address.entries)];
        if (!name || !entries.length || entries.some(e => !/^[0-9a-fA-F:.]+(?:\/\d{1,3})?$/.test(e)))
          return fail("Invalid IP address or CIDR");
        if (addresses.some(o => o.id !== address.id && o.name.toLowerCase() === name.toLowerCase()))
          return fail("Address object names must be unique");
        id = address.id || `address-${++firewallNextId}`;
        const index = addresses.findIndex(o => o.id === id);
        addresses.splice(index < 0 ? addresses.length : index, index < 0 ? 0 : 1,
          { id, name, entries, description: address.description || "" });
        break;
      }
      case "delete-address": {
        const uses = rules.filter(r => [r.source, r.destination].some(e => e.type === "addressObject" && e.ids.includes(id)));
        const forwards = firewallDraft.portForwards.filter(f => f.source?.type === "addressObject" && f.source.ids.includes(id));
        if (uses.length || forwards.length) return fail("Remove address object references first: " + [...uses, ...forwards].map(r => r.name).join(", "));
        firewallDraft.addresses = addresses.filter(o => o.id !== id);
        break;
      }
      case "save-rule": {
        const index = rules.findIndex(r => r.id === rule.id);
        if (rule.id && index < 0) return fail("This rule no longer exists.");
        id = rule.id || `rule-${++firewallNextId}`;
        rules.splice(index < 0 ? rules.length : index, index < 0 ? 0 : 1, { ...rule, id });
        break;
      }
      case "reorder-rules": {
        const byId = new Map(rules.map(r => [r.id, r]));
        if (ids.length !== rules.length || new Set(ids).size !== rules.length || ids.some(key => !byId.has(key)))
          return fail("The new order must include every rule once.");
        firewallDraft.rules = ids.map(key => byId.get(key));
        break;
      }
      case "delete-rule":
        firewallDraft.rules = rules.filter(r => r.id !== id);
        break;
      case "save-service": {
        const index = services.findIndex(s => s.id === service.id);
        if (service.id && index < 0) return fail("This service is unavailable for editing.");
        if ([...firewallCatalog.services, ...services].some(s => s.id !== service.id && s.name.toLowerCase() === service.name.toLowerCase()))
          return fail("A service already has that name.");
        id = service.id || `service-${++firewallNextId}`;
        services.splice(index < 0 ? services.length : index, index < 0 ? 0 : 1, { ...service, id, builtin: false });
        break;
      }
      case "delete-service":
        if (rules.some(r => r.service.serviceId === id)) return fail("Remove this service from its firewall rules before deleting it.");
        if (firewallDraft.portForwards.some(f => f.service.serviceId === id)) return fail("Remove this app from its port forwards first.");
        firewallDraft.services = services.filter(s => s.id !== id);
        break;
      case "save-group": {
        const name = group.name.trim();
        const index = groups.findIndex(g => g.id === group.id);
        if (!name || name.length > 100) return fail("Enter a group name from 1 to 100 characters.");
        if (group.id && index < 0) return fail("No custom firewall group with that ID.");
        if (firewallGroups().some(g => g.id !== group.id && g.name.toLowerCase() === name.toLowerCase()))
          return fail("Firewall group names must be unique.");
        id = group.id || `group-${++firewallNextId}`;
        groups.splice(index < 0 ? groups.length : index, index < 0 ? 0 : 1, { id, name });
        break;
      }
      case "delete-group": {
        if (!groups.some(g => g.id === id)) return fail("No custom firewall group with that ID.");
        const uses = rules.filter(r => [r.source, r.destination].some(e => e.type === "group" && e.ids.includes(id)));
        if (uses.length) return fail(`Remove this group from its firewall rules first: ${uses.map(r => r.name).join(", ")}`);
        const members = devices.filter(d => (d.groups || []).includes(id));
        if (members.length) return fail(`Remove the firewall group from its devices first: ${members.map(d => d.name).join(", ")}`);
        firewallDraft.groups = groups.filter(g => g.id !== id);
        break;
      }
      default:
        return fail("Unknown firewall operation.");
    }
    firewallRevision++;
    return { ok: true, id, policy: firewallView() };
  }
  function firewallChanges() {
    const changes = [];
    for (const [collection, label] of [["services", "app or port"], ["groups", "firewall group"], ["addresses", "address object"], ["rules", "firewall rule"], ["portForwards", "port forward"]]) {
      const before = new Map(firewallApplied[collection].map(item => [item.id, item]));
      for (const item of firewallDraft[collection]) {
        const old = before.get(item.id);
        if (JSON.stringify(old) !== JSON.stringify(item)) changes.push(`${old ? "Edit" : "Add"} ${label} ${item.name}`);
        before.delete(item.id);
      }
      for (const item of before.values()) changes.push(`Remove ${label} ${item.name}`);
    }
    const retained = (from, other) => from.filter(rule => other.some(r => r.id === rule.id)).map(rule => rule.id).join(",");
    if (retained(firewallDraft.rules, firewallApplied.rules) !== retained(firewallApplied.rules, firewallDraft.rules))
      changes.push("Reorder firewall rules");
    return changes;
  }
  function resetFirewallDraft() {
    firewallDraft = structuredClone(firewallApplied);
    firewallActive = firewallApplied;
    firewallRevision++;
  }
  const dnsPresets = { default: { label: "Default", resolver: "adguard", web: 3000 },
    family: { label: "Family", resolver: "adguard", web: 3001 },
    kids: { label: "Kids", resolver: "adguard", web: 3002 },
    strict: { label: "Strict", resolver: "adguard", web: 3003 } };
  const dnsResolvers = { adguard: { label: "Dedicated AdGuard Home" }, quad9: { label: "Quad9" }, cloudflare: { label: "Cloudflare" } };
  const dnsSite = { family: "family", strict: "strict" };
  let dnsTiers = {}, dnsTiers0 = {};
  const dnsSettings = () => {
    const networkTiers = Object.fromEntries(networks0.map(n => [n.name, n.dnsTier || dnsSite[n.name] || "default"]));
    const used = new Set(Object.values(networkTiers));
    const appliedTiers = { ...Object.fromEntries(Object.entries(dnsPresets).filter(([id]) => used.has(id))), ...dnsTiers0 };
    const networkPorts = Object.fromEntries(networks0.map(n => [n.name, {
      vlan: n.vlan, dns: 5300 + n.vlan,
      ...(appliedTiers[networkTiers[n.name]].web ? { web: 3000 + n.vlan } : {})
    }]));
    return { tiers: { ...dnsPresets, ...dnsTiers }, resolvers: dnsResolvers, savedTiers: Object.keys(dnsTiers),
      appliedTiers, siteNetworkTiers: dnsSite, networkTiers, networkPorts, adminGateway: "10.200.0.1" };
  };
  function saveDemoTier({ id, label, resolver, filtering, create }) {
    if (!/^[a-z][a-z0-9-]{0,23}$/.test(id) || id === "site" || !label || !Object.hasOwn(dnsResolvers, resolver))
      return { ok: false, error: "Enter a valid profile ID, name and resolver" };
    if (create && Object.hasOwn({ ...dnsPresets, ...dnsTiers }, id)) return { ok: false, error: "A DNS profile with this ID already exists" };
    if (id === "default" && resolver !== "adguard") return { ok: false, error: "Default uses shared AdGuard" };
    if (filtering && resolver !== "adguard") return { ok: false, error: "Filtering settings require AdGuard" };
    dnsTiers[id] = { label, resolver, ...(resolver === "adguard" ? { web: dnsPresets[id]?.web || 15401 } : {}),
      ...(filtering ? { filtering } : {}) };
    return { ok: true, dirty: true };
  }
  const access = n => ({ ...CAT.roles[n.role].access, ...(n.access || {}) });
  // Filtering profiles: the real pkgs/profiles.json (demo.sh serves it next to the page)
  const PCAT = (() => { const x = new XMLHttpRequest(); x.open("GET", "../profiles.json", false); x.send(); return JSON.parse(x.responseText); })();
  let profiles = JSON.parse(JSON.stringify(PCAT.defaults)), profiles0 = JSON.parse(JSON.stringify(profiles));
  const AG_SERVICES = [["youtube", "YouTube"], ["tiktok", "TikTok"], ["instagram", "Instagram"], ["facebook", "Facebook"], ["snapchat", "Snapchat"], ["roblox", "Roblox"],
    ["fortnite", "Fortnite"], ["minecraft", "Minecraft"], ["discord", "Discord"], ["twitch", "Twitch"], ["netflix", "Netflix"], ["reddit", "Reddit"], ["steam", "Steam"], ["x", "X (Twitter)"]]
    .map(([id, name]) => ({ id, name }));
  const netView = n => ({ ...n, label: n.label || n.name, color: n.color || CAT.roles[n.role].color, desc: CAT.roles[n.role].desc,
    access: access(n), overrides: Object.keys(n.access || {}).sort(), devices: devices.filter(d => d.vlan === n.name).length });
  // Driver framework (phase 1): the real catalog (demo.sh serves pkgs/drivers.json next to the page)
  const DRV = (() => { const x = new XMLHttpRequest(); x.open("GET", "../drivers.json", false); x.send(); return JSON.parse(x.responseText); })();
  const NUT0 = DRV.nutDefaults;
  let drivers = {}, hardware = [], drivers0 = {}, hardware0 = [];
  const demoPaired = new Set();
  const demoWritable = new Set();   // fixture APs whose demo agent accepts owner-granted changes
  const demoStale = new Set();      // fixture APs whose last survey is too old to act on (helios-ctl aethon_status)
  const demoPending = {};   // Set up issued, fingerprint not yet entered
  // Owner-granted writes (Aethon alpha.4 API, shared VLANs from alpha.5) on the fixture AP only; synthetic grants and transactions.
  const demoWrite = {};
  function demoWriteState(id) {
    return demoWrite[id] ||= {
      slots: [
        { slot: "wl0", interface: "eth6", ssid: "Demo Home", enabled: true, authentication: "psk2" },
        { slot: "wl0.1", interface: "wl0.1", ssid: "Demo IoT", enabled: true, authentication: "psk2" },
        { slot: "wl1.1", interface: "wl1.1", ssid: "Demo Guest", enabled: true, authentication: "psk2" }],
      grants: [{ slot: "wl0.1", vlan: 40 }, { slot: "wl1.1", vlan: 40 }, { slot: "wl1.1", vlan: 50 }],
      rename: ["wl0", "wl1.1"],
      assignments: [{ slot: "wl0.1", vlan: 40, state: "active", error: null }],
      sharedVlans: true, change: null, cooldown: 0 };
  }
  function demoSlots(w) {
    const byVlan = Object.fromEntries(networks.map(n => [n.vlan, n]));
    return w.slots.map(slot => {
      const a = w.assignments.find(x => x.slot === slot.slot);
      const granted = w.grants.filter(g => g.slot === slot.slot && g.vlan !== 30).map(g => g.vlan);
      return { ...slot, assignment: a ? { ...a, network: byVlan[a.vlan]?.name || null, label: byVlan[a.vlan]?.label || null } : null,
        choices: a ? [] : granted.filter(v => byVlan[v]).map(v => ({ network: byVlan[v].name, label: byVlan[v].label || byVlan[v].name, vlan: v,
            sharedWith: w.assignments.filter(x => x.vlan === v && x.slot !== slot.slot).map(x => ({ slot: x.slot, ssid: w.slots.find(y => y.slot === x.slot)?.ssid || null })) }))
          .filter(c => w.sharedVlans || !c.sharedWith.length),
        unmatchedGrants: granted.filter(v => !byVlan[v]), renamable: w.rename.includes(slot.slot) };
    });
  }
  function demoAethon(d) {
    const writable = demoWritable.has(d.id), w = writable ? demoWriteState(d.id) : null;
    const slots = writable ? w.slots : [{ slot: "wl0.1", interface: "wl0.1", ssid: "Demo IoT", enabled: true, authentication: "psk2" }];
    const slot = slots.find(x => x.slot === "wl0.1");
    const network = (d.ssids || []).find(x => x.ssid === slot.ssid)?.network;
    const vlan = networks.find(n => n.name === network)?.vlan;
    const base = { paired: true, health: "reachable", surveyedAt: Math.floor(T()), writeSupported: writable, status: writable ? "writable" : "read-only",
      advertisedMethods: writable ? ["ssid"] : [], transactionStatus: writable ? "available" : "unavailable",
      grants: writable ? w.grants : [], managementVlan: writable ? 30 : null, renameSlots: writable ? w.rename : [], sharedVlans: writable && w.sharedVlans,
      assignments: [{...slot, desiredNetwork: network || null, desiredVlan: vlan || null, observedVlan: 40, bridge: "br40", taggedParent: "eth0", status: !network ? "unconfigured" : vlan === 40 ? "topology-match" : "drift"}],
      inventory: { model: "Demo AP (simulated)", firmwareBuild: "388.13", radios: ["eth6"], ssidSlots: slots,
        wirelessClients: { complete: true, interfaces: slots.filter(x => x.slot !== "wl0").map(x => ({interface: x.interface, associationAvailable: true, apIsolate: true})), clients: [] },
        topology: { complete: true, links: [{name: "eth0", carrier: true}], bridges: [{name: "br40", members: ["eth0.40", "wl0.1"]}], vlans: [{name: "eth0.40", vlan: 40, parent: "eth0"}] } } };
    // What Photosphere's "AP commands" fills in: the AP's home network (its management VLAN) and the slots.
    const home = networks.find(n => n.vlan === 30);
    Object.assign(base, { apNetworks: networks.filter(n => typeof n.vlan === "number").map(n => ({ name: n.name, label: n.label || n.name, vlan: n.vlan })),
      knownSlots: slots.map(x => x.slot),
      ...(home ? { apHome: { address: home.prefix + ".20", network: home.name, label: home.label || home.name, vlan: home.vlan, helios: home.prefix + ".1" } } : {}) });
    if (!writable) return base;
    const change = w.change && { ...w.change, remainingSeconds: Math.max(0, Math.round(w.change.deadline - T())) };
    return { ...base, state: { grants: w.grants, managementVlan: 30, assignments: w.assignments, pending: { pending: !!w.change } },
      slots: demoSlots(w), ...(change ? { change } : {}) };
  }
  function demoAethonWrite(action, id, stdin) {
    if (!demoWritable.has(id)) return {ok: false, error: "This AP's Aethon doesn't accept changes. It needs Aethon 0.1.0-alpha.4 or later and a grant on the AP."};
    const w = demoWriteState(id);
    let d = {}; try { d = JSON.parse(stdin || "{}"); } catch (e) { return {ok: false, error: "expected a JSON object on stdin"}; }
    const target = () => {
      const n = networks.find(x => x.name === d.network);
      if (!n) return {error: "Choose one of HeliOS's applied networks."};
      if (!w.grants.some(g => g.slot === d.slot && g.vlan === n.vlan)) return {error: `Moving ${d.slot} to ${n.label} (VLAN ${n.vlan}) isn't granted on the AP. On the AP run: aethon grant /jffs/aethon ${d.slot} ${n.vlan}`};
      return {n};
    };
    const view = c => ({ ...c, remainingSeconds: Math.max(0, Math.round(c.deadline - T())) });
    if (action === "plan" || action === "stage") {
      const {n, error} = target();
      if (error) return {ok: false, error};
      // A slot staged onto a VLAN another slot already carries joins that bridge: two operations.
      const joins = w.assignments.some(a => a.vlan === n.vlan && a.slot !== d.slot);
      if (joins && !w.sharedVlans) return {ok: false, error: `${n.label} (VLAN ${n.vlan}) already carries another Wi-Fi network, and this AP's Aethon gives each VLAN to one Wi-Fi network. Sharing a VLAN needs Aethon 0.1.0-alpha.5 or later.`};
      const plan = { slot: d.slot, vlan: n.vlan, operations: joins ? 2 : 7, rollbackOperations: joins ? 2 : 7, associatedClients: 0, apIsolate: true, conflicts: [], expectedDisconnect: true, joinsExistingVlan: joins };
      if (action === "plan") return {ok: true, plan, network: n.name, label: n.label};
      if (w.change) return {ok: false, error: "A change to this AP is already waiting to be confirmed."};
      if (T() < w.cooldown) return {ok: false, error: "Aethon allows one change a minute. Wait a minute and try again."};
      w.change = { transaction: "aethon-" + "0".repeat(31) + "1", slot: d.slot, vlan: n.vlan, network: n.name, label: n.label, stagedAt: Math.floor(T()), deadline: Math.floor(T()) + (d.seconds || 120) };
      return new Promise(res => setTimeout(() => res({ok: true, plan, change: view(w.change)}), 700));
    }
    if (action === "check" || action === "confirm" || action === "rollback") {
      const c = w.change;
      if (!c) return {ok: false, error: "No change is waiting on this AP."};
      const evidence = { available: true, stations: 0, verified: [] };
      const done = outcome => { w.change = null; w.cooldown = T() + 60; return {ok: true, result: outcome, change: view(c)}; };
      if (action === "rollback") return done({outcome: "rolled-back", reason: "operator"});
      if (T() > c.deadline) return done({outcome: "rolled-back", reason: "expired"});
      if (action === "confirm" && d.acceptNoClients === true) {
        w.assignments.push({ slot: c.slot, vlan: c.vlan, state: "active", error: null });
        return done({outcome: "confirmed", evidence});
      }
      return {ok: true, result: {outcome: "needs-acceptance", remainingSeconds: Math.round(c.deadline - T()), evidence}, change: view(c)};
    }
    if (action === "rename") {
      const slot = w.slots.find(x => x.slot === d.slot);
      if (!slot || !w.rename.includes(d.slot)) return {ok: false, error: `Renaming ${d.slot} isn't allowed on the AP. On the AP run: aethon grant /jffs/aethon --ssid-name ${d.slot}`};
      const size = new TextEncoder().encode(d.ssid || "").length;
      if (!size || size > 32) return {ok: false, error: "the Wi-Fi name must be 1 to 32 bytes"};
      if (/^ | $|[\u0000-\u001f\u007f-\u00a0\u00ad\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/u.test(d.ssid)) return {ok: false, error: "Wi-Fi names must be visible text: no invisible, direction-changing or special spaces, and no space at either end"};
      slot.ssid = d.ssid;
      return {ok: true, rename: {slot: d.slot, ssid: d.ssid, restartingWireless: true}};
    }
    return {ok: false, error: "unknown Aethon action"};
  }
  const detected = {
    time: Math.floor(now0 - 7200),
    ports: [
      { name: "trunk0", mac: "02:00:00:00:01:01", driver: "igc", bus: "pci", speed: 2500, carrier: true, role: "trunk" },
      { name: "rescue0", mac: "02:00:00:00:01:02", driver: "r8169", bus: "pci", speed: 1000, carrier: false, role: "rescue" },
      { name: "enp4s0", mac: "02:00:00:00:01:03", driver: "igc", bus: "pci", speed: 1000, carrier: true, role: "free" },
      { name: "enp5s0", mac: "02:00:00:00:01:04", driver: "igc", bus: "pci", speed: 0, carrier: false, role: "free" },
      { name: "enx020000000105", mac: "02:00:00:00:01:05", driver: "r8152", bus: "usb", speed: 1000, carrier: true, role: "free" },
    ],
    usb: [{ id: "051d:0002", vendor: "American Power Conversion", product: "Back-UPS ES 700G", serial: "4B0000X00001", kind: "ups" }],
    lldp: [
      { localPort: "trunk0", chassis: "switch-1", mgmtIp: "10.204.0.2", sysDescr: "Managed 8-port gigabit switch", port: "Ethernet1/0/8", portDescr: "uplink to router", capabilities: ["Bridge"] },
      { localPort: "trunk0", chassis: "ap-1", mgmtIp: "10.204.0.3", sysDescr: "Wi-Fi 6 access point", port: "eth0", portDescr: "eth0", capabilities: ["WLAN Access Point"] },
    ],
  };
  const drvOn = n => (drivers[n] ? drivers[n].enabled : DRV.drivers[n].default) !== false;
  const slug = t => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const netLabel = n => (networks.find(x => x.name === n) || { label: n }).label;
  const vlanOf = n => (networks.find(x => x.name === n) || { vlan: "?" }).vlan;
  const portMapped = p => { const r = hardware.find(d => d.kind === "router"); return r && r.ports.find(e => (e.match.mac && p.bus !== "dsa" && e.match.mac === p.mac) || (e.match.name && e.match.name === p.name)); };
  function checklist(d) {
    const out = [];
    const vl = n => `${vlanOf(n)} (${netLabel(n)})`;
    for (const p of d.ports || []) {
      const note = p.note ? ` — ${p.note}` : "";
      if (p.mode === "access") out.push(`Port ${p.port}: access — untagged VLAN ${vl(p.network)}${note}`);
      else if (p.mode === "trunk") out.push(`Port ${p.port}: trunk — tagged VLANs ${(p.networks === "all" ? networks.map(n => n.name) : p.networks).map(vl).join(", ")}${p.wan ? ", 10 (WAN)" : ""}${note}`);
      else if (p.mode === "wan") out.push(`Port ${p.port}: WAN — untagged VLAN 10 (modem)${note}`);
      else out.push(`Port ${p.port}: unused — disable it or leave it empty${note}`);
    }
    for (const x of d.ssids || []) out.push(`SSID “${x.ssid}” → VLAN ${vl(x.network)}${x.hidden ? " — hide the SSID" : ""}`);
    return out;
  }
  function suggestions() {
    const out = [];
    for (const u of detected.usb) if (u.kind === "ups" && !hardware.some(d => d.kind === "ups" && d.match.usb === u.id))
      out.push({ kind: "ups", driver: "nut", reason: `${u.vendor} ${u.product} found on USB`,
        device: { id: "ups", kind: "ups", driver: "nut", label: `${DRV.upsVendors[u.id.split(":")[0]] || u.vendor} ${u.product}`, match: { usb: u.id, serial: u.serial }, nutDriver: "usbhid-ups" } });
    const free = detected.ports.filter(p => !["trunk", "rescue"].includes(p.role) && !portMapped(p));
    if (free.length && !hardware.some(d => d.kind === "router"))
      out.push({ kind: "ports", driver: "local-ports", reason: `${free.length} spare Ethernet port${free.length === 1 ? "" : "s"} found (${free.map(p => p.name).join(", ")})`,
        device: { id: "router", kind: "router", driver: "local-ports", label: "This router", ports: free.map(p => ({ match: { mac: p.mac }, mode: "unused" })) } });
    for (const n of detected.lldp) if (!hardware.some(d => d.label === n.chassis)) {
      const ap = n.capabilities.some(c => /access point/i.test(c));
      out.push({ kind: ap ? "ap" : "switch", driver: "manual", reason: `${ap ? "Access point" : "Switch"} “${n.chassis}” announced itself on ${n.localPort} (${n.mgmtIp})`,
        device: { id: slug(n.chassis), kind: ap ? "ap" : "switch", driver: "manual", label: n.chassis, notes: `Found via LLDP on ${n.localPort}; management address ${n.mgmtIp}.`,
          ports: ap ? [{ port: "uplink", mode: "trunk", networks: "all", wan: false }] : [], ...(ap ? { ssids: [] } : {}) } });
    }
    // Found from DHCP leases / neighbours (no LLDP): by hostname, or maker only
    const lan = [
      { mac: "02:de:00:00:00:1a", ip: "10.201.0.20", network: "family", kind: "ap", label: "Demo-AP-01", why: "10.201.0.20 on Family (named Demo-AP-01, made by ASUSTek Computer) looks like an access point." },
      { mac: "02:de:00:00:00:1b", ip: "10.204.0.6", network: "mgmt", kind: null, label: "Ubiquiti 10.204.0.6", why: "10.204.0.6 on Mgmt (made by Ubiquiti Networks) looks like a switch or an access point." }];
    for (const e of lan) if (!hardware.some(d => d.mac === e.mac))
      out.push({ kind: e.kind || "switch", driver: "manual", guess: !e.kind, network: e.network, reason: e.why,
        device: { id: slug(e.label), kind: e.kind || "switch", driver: "manual", label: e.label, mac: e.mac, notes: `Management address ${e.ip}`,
          ports: e.kind === "ap" ? [{ port: "uplink", mode: "access", network: e.network }] : [], ...(e.kind === "ap" ? { ssids: [] } : {}) } });
    return out;
  }
  function validHw(d, others) {
    if (!/^[a-z][a-z0-9-]{0,31}$/.test(d.id || "")) return "id must be lowercase letters, digits or dashes, starting with a letter (max 32)";
    if (others.some(x => x.id === d.id)) return `a device with id '${d.id}' already exists`;
    if (!["router", "switch", "ap", "ups"].includes(d.kind)) return "kind must be router, switch, ap or ups";
    if (d.kind === "router" && d.id !== "router") return "the router device must have id 'router'";
    if (d.kind === "router" && others.some(x => x.kind === "router")) return "there can be only one router device";
    if (d.driver !== { router: "local-ports", switch: "manual", ap: "manual", ups: "nut" }[d.kind]) return `driver '${d.driver}' doesn't fit a ${d.kind}`;
    if (!String(d.label || "").trim()) return "label is required";
    if (d.kind === "ups") {
      if (!/^[0-9a-f]{4}:[0-9a-f]{4}$/i.test((d.match || {}).usb || "")) return "a UPS needs match.usb as vvvv:pppp (hex)";
      return null;
    }
    const seen = new Set(); let wans = 0;
    for (const p of d.ports || []) {
      const name = d.kind === "router" ? ((p.match || {}).mac || (p.match || {}).name) : p.port;
      if (!name) return d.kind === "router" ? "every router port needs match.mac or match.name" : "every port needs a name";
      if (seen.has(name)) return `port ${name} is listed twice`;
      seen.add(name);
      if (d.kind === "router") {
        const det = detected.ports.find(x => (p.match.mac && x.mac === p.match.mac) || (p.match.name && x.name === p.match.name));
        if (det && ["trunk", "rescue"].includes(det.role)) return `${det.name} is the ${det.role} port and can't be mapped`;
      }
      if (!["access", "trunk", "wan", "unused"].includes(p.mode)) return `port ${name}: unknown mode '${p.mode}'`;
      if (p.mode === "access" && !networks.some(n => n.name === p.network)) return `port ${name}: access needs a network`;
      if (p.mode === "trunk") {
        if (p.networks !== "all" && !(Array.isArray(p.networks) && p.networks.every(n => networks.some(x => x.name === n)))) return `port ${name}: trunk networks must be "all" or a list of networks`;
        if (p.networks !== "all" && !p.networks.length && !p.wan) return `port ${name}: a trunk needs at least one network`;
      }
      if (p.mode === "wan") wans++;
    }
    if (d.kind === "router" && wans > 1) return "only one router port can be the WAN port";
    for (const x of d.ssids || []) {
      if (d.kind !== "ap") return "only access points have SSIDs";
      if (!x.ssid || x.ssid.length > 32) return "an SSID must be 1-32 characters";
      if (!networks.some(n => n.name === x.network)) return `SSID ${x.ssid}: unknown network`;
    }
    return null;
  }
  // Remote access (docs/heliosphere.md). Secrets (client keys, egress files) never enter this state.
  let heliosphereOn = true;
  let dnsUpstreamDown = false;   // browser test: __solMock.setDnsUpstreamDown(true)
  let remote = { ingress: { tailscale: { enabled: true, exitNode: true, hostname: "heliosphere", lan: [] },
      wireguard: { enabled: true, port: 51820, lan: [], tunnel: "full", keepalive: 25, mtu: null, peers: [{ name: "phone-1", publicKey: "mockPubKeyPhone1AAAAAAAAAAAAAAAAAAAAAAAAA=", ip: "10.206.0.2", psk: true }, { name: "laptop-1", publicKey: "mockPubKeyLaptop1AAAAAAAAAAAAAAAAAAAAAAAA=", ip: "10.206.0.3" }] },
      openvpn: { enabled: true, port: 1194, proto: "udp", clients: [{ name: "tablet-1", serial: "3F9A0C21D4E5B678", revoked: false }], lan: [] },
      proxy: { enabled: false, socksPort: 1080, httpPort: 3128, networks: [], users: [] } },
    egress: { mode: "direct", killswitch: true, proxy: { type: "socks5", host: "proxy.example.net", port: 1080 } } };
  let remote0 = JSON.parse(JSON.stringify(remote));
  const egressFiles = { wireguard: false, openvpn: false, auth: false };
  let serverKey = "mockServerKey0000000000000000000000000000000=";
  const RESERVED_PORTS = [22, 53, 67, 123, 443, 2586, 3493, 5353, 9090, 41641];
  const rnd = n => Array.from({ length: n }, () => "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"[Math.floor(Math.random() * 64)]).join("");
  const ovSerial = () => Array.from({ length: 16 }, () => "0123456789ABCDEF"[Math.floor(Math.random() * 16)]).join("");
  const ovConfig = ov => {
    const pem = (t, n, label = t.toUpperCase()) => `<${t}>\n-----BEGIN ${label}-----\n${rnd(n)}\n-----END ${label}-----\n</${t}>\n`;
    return `client\ndev tun\nproto ${ov.proto}\nremote vpn.example.net ${ov.port}\nnobind\npersist-key\npersist-tun\nremote-cert-tls server\n` +
      "verify-x509-name heliosphere name\ntls-version-min 1.3 or-highest\ncipher AES-256-GCM\ndata-ciphers AES-256-GCM:CHACHA20-POLY1305\nauth-nocache\n" +
      pem("ca", 60, "CERTIFICATE") + pem("cert", 60, "CERTIFICATE") + pem("key", 60, "PRIVATE KEY") + pem("tls-crypt-v2", 60, "OpenVPN tls-crypt-v2 client key");
  };
  const nameOk = n => /^[a-z0-9][a-z0-9-]{0,31}$/.test(n || "");
  function fakeQr(text) {   // QR-like (finder patterns + noise), not scannable
    const N = 29; let seed = 0; for (const c of text) seed = (seed * 31 + c.charCodeAt(0)) >>> 0;
    const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
    const finder = (x, y) => x < 8 && y < 8 || x >= N - 8 && y < 8 || x < 8 && y >= N - 8;
    let d = "";
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      let on;
      if (finder(x, y)) { const lx = x < 8 ? x : x - (N - 8), ly = y < 8 ? y : y - (N - 8), m = Math.max(Math.abs(lx - 3.5), Math.abs(ly - 3.5)); on = m <= 3.5 && (m > 2.5 || m <= 1.5); }
      else on = rand() < 0.5;
      if (on) d += `M${x},${y}h1v1h-1z`;
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2 -2 ${N + 4} ${N + 4}" shape-rendering="crispEdges"><rect x="-2" y="-2" width="${N + 4}" height="${N + 4}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
  }
  function validRemote(r) {
    const i = r.ingress, ports = [];
    for (const [k, v] of [["WireGuard port", i.wireguard.port], ["OpenVPN port", i.openvpn.port], ["SOCKS port", i.proxy.socksPort], ["HTTP port", i.proxy.httpPort]]) {
      if (!Number.isInteger(v) || v < 1 || v > 65535) return `${k} must be 1-65535`;
      if (RESERVED_PORTS.includes(v)) return `${k}: ${v} is reserved for another service`;
      ports.push(v);
    }
    if (new Set(ports).size !== ports.length) return "ports must all be different";
    if (!["udp", "tcp"].includes(i.openvpn.proto)) return "OpenVPN protocol must be udp or tcp";
    if (!i.proxy.networks.every(n => networks.some(x => x.name === n))) return "unknown network in the proxy's networks";
    if (i.proxy.enabled && !i.proxy.users.length) return "the proxy needs at least one user";
    if (i.tailscale.enabled && !i.tailscale.exitNode && !i.tailscale.lan.length) return "Tailscale needs the exit node or at least one home network, or it gives devices nothing";
    if (i.wireguard.tunnel === "split" && !i.wireguard.lan.length) return "“Only home networks” needs at least one home network to reach";
    if (!Number.isInteger(i.wireguard.keepalive) || i.wireguard.keepalive < 0 || i.wireguard.keepalive > 600) return "wireguard.keepalive must be 0 (off) to 600 seconds";
    if (i.wireguard.mtu !== null && (!Number.isInteger(i.wireguard.mtu) || i.wireguard.mtu < 1280 || i.wireguard.mtu > 1500)) return "wireguard.mtu must be empty (automatic) or 1280 to 1500";
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(i.tailscale.hostname)) return "tailscale.hostname: lowercase letters, digits and dashes (max 63)";
    if (i.proxy.enabled && !i.proxy.networks.length) return "the proxy needs at least one home network (it isn't offered on the internet: it has no encryption)";
    const e = r.egress;
    if (!["direct", "wireguard", "openvpn", "proxy"].includes(e.mode)) return "unknown way out";
    if (typeof e.killswitch !== "boolean") return "kill switch must be on or off";
    if (e.mode === "wireguard" && !egressFiles.wireguard) return "upload a WireGuard config first";
    if (e.mode === "openvpn" && !egressFiles.openvpn) return "upload an OpenVPN config first";
    if (e.mode === "proxy") {
      if (!["socks5", "http"].includes(e.proxy.type)) return "proxy type must be socks5 or http";
      if (!/^[A-Za-z0-9.-]+$/.test(e.proxy.host || "")) return "enter the proxy's host name or address";
      if (!Number.isInteger(e.proxy.port) || e.proxy.port < 1 || e.proxy.port > 65535) return "proxy port must be 1-65535";
    }
    return null;
  }
  function remoteChanges() {
    const m = [], a = remote0.ingress, b = remote.ingress;
    const flag = (label, x, y) => { if (x.enabled !== y.enabled) m.push(`${y.enabled ? "Enable" : "Disable"} ${label}`); };
    flag("Tailscale exit", a.tailscale, b.tailscale); flag("WireGuard", a.wireguard, b.wireguard); flag("OpenVPN", a.openvpn, b.openvpn); flag("proxy", a.proxy, b.proxy);
    if (a.wireguard.port !== b.wireguard.port) m.push(`Change WireGuard port to ${b.wireguard.port}`);
    if (["exitNode", "hostname", "lan"].some(k => JSON.stringify(a.tailscale[k]) !== JSON.stringify(b.tailscale[k]))) m.push("Change Tailscale settings");
    if (["tunnel", "keepalive", "mtu", "lan"].some(k => JSON.stringify(a.wireguard[k]) !== JSON.stringify(b.wireguard[k]))) m.push("Change WireGuard settings");
    if (JSON.stringify(a.openvpn.lan) !== JSON.stringify(b.openvpn.lan)) m.push("Change OpenVPN home networks");
    for (const y of b.wireguard.peers) { const x = a.wireguard.peers.find(q => q.name === y.name); if (x && x.publicKey !== y.publicKey) m.push(`New key for WireGuard peer ${y.name}`); }
    for (const y of b.openvpn.clients) { const x = a.openvpn.clients.find(q => q.name === y.name && !q.revoked); if (x && !y.revoked && x.serial !== y.serial) m.push(`New certificate for OpenVPN client ${y.name}`); }
    if (a.openvpn.port !== b.openvpn.port || a.openvpn.proto !== b.openvpn.proto) m.push(`Change OpenVPN to ${b.openvpn.port}/${b.openvpn.proto}`);
    if (["socksPort", "httpPort"].some(k => a.proxy[k] !== b.proxy[k]) || JSON.stringify(a.proxy.networks) !== JSON.stringify(b.proxy.networks)) m.push("Change proxy settings");
    const diff = (label, xs, ys, key, extra) => { for (const y of ys) if (!xs.some(x => x[key] === y[key])) m.push(`Add ${label} ${y[key]}`);
      for (const x of xs) if (!ys.some(y => y[key] === x[key])) m.push(`Remove ${label} ${x[key]}`); if (extra) extra(xs, ys); };
    diff("WireGuard peer", a.wireguard.peers, b.wireguard.peers, "name");
    diff("OpenVPN client", a.openvpn.clients, b.openvpn.clients, "name", (xs, ys) => { for (const y of ys) { const x = xs.find(q => q.name === y.name); if (x && !x.revoked && y.revoked) m.push(`Revoke OpenVPN client ${y.name}`); } });
    diff("proxy user", a.proxy.users.map(name => ({ name })), b.proxy.users.map(name => ({ name })), "name");
    const e0 = remote0.egress, e1 = remote.egress;
    if (e0.mode !== e1.mode) m.push(`Way out: ${e0.mode} → ${e1.mode}`);
    if (e0.killswitch !== e1.killswitch) m.push(`Kill switch ${e1.killswitch ? "on" : "off"}`);
    if (JSON.stringify(e0.proxy) !== JSON.stringify(e1.proxy)) m.push("Change upstream proxy");
    return m;
  }
  const outages = [
    { down_at: now0 - 86400 * 5 - 3600 * 3, up_at: now0 - 86400 * 5 - 3600 * 3 + 420, duration: 420 },
    { down_at: now0 - 86400 * 2 - 3600 * 9, up_at: now0 - 86400 * 2 - 3600 * 9 + 95, duration: 95 },
    { down_at: now0 - 3600 * 6, up_at: now0 - 3600 * 6 + 187, duration: 187 },
  ];
  const commits = [
    ["Pause vesta", 3600 * 1.2], ["Add pluto (iot, default)", 3600 * 5], ["Backup: AdGuard settings", 3600 * 20],
    ["Edit ceres: profile", 86400 * 1.4], ["Change qos settings", 86400 * 2.1], ["Add ganymede (family, adult)", 86400 * 3],
    ["Add jupiter (mgmt, admin) (+1 more)", 86400 * 4], ["Initial snapshot of /etc/nixos", 86400 * 6],
  ].map(([subject, ago], i) => ({ rev: (Math.random().toString(16) + "00000000").slice(2, 10) + i, short: "", time: now0 - ago, author: i === 7 ? "admin" : "helios", subject }));
  commits.forEach(c => { c.short = c.rev.slice(0, 8); });

  // traffic counters: smooth pseudo-random rates
  const ifs = ["wan", "trusted", "family", "iot", "strict", "mgmt", "tailscale0", "ve-heliosphere", "trunk0"];
  const ctr = Object.fromEntries(ifs.map(i => [i, { rx: 1e12 * Math.random(), tx: 1e11 * Math.random() }]));
  let lastT = T();
  function rates(i, t) {
    const w = Math.sin(t / 9) * 0.35 + Math.sin(t / 3.7) * 0.15 + 0.6;
    const base = { wan: [620e6, 24e6], family: [8e6, 380e6], iot: [2e6, 140e6], trusted: [9e6, 95e6], strict: [0.1e6, 1.5e6],
      mgmt: [0.05e6, 0.08e6], tailscale0: [3e6, 6e6], "ve-heliosphere": [1.2e6, 18e6], trunk0: [650e6, 640e6] }[i];
    return [base[0] * w, base[1] * (0.7 + 0.3 * Math.cos(t / 5))];
  }
  window.__solMock = { rates, setHeliosphere: on => { heliosphereOn = on; }, setDnsUpstreamDown: on => { dnsUpstreamDown = on; } };
  window.__solMock.setRebootStatus = status => { reboot = status || defaultReboot; };

  // Explicit test fixture; never presented as a real hardware connection.
  window.__solMock.aethonFixture = () => {
    const ap = {id: "demo-aethon", kind: "ap", driver: "manual", label: "Demo Aethon", ports: [], ssids: [{ssid: "Demo IoT", network: "iot"}]};
    hardware.push(ap);
    demoPaired.add(ap.id);
    demoWritable.add(ap.id);
    demoStale.add(ap.id);
    hardware.push({id: "demo-aethon-new", kind: "ap", driver: "manual", label: "Demo New AP", ports: [], ssids: []});
  };
  function devicesOut() {
    const t = T();
    const list = devices.map(d => ({ ...d, known: true, online: !offline.has(d.name) && !d.blocked, neigh_state: "REACHABLE",
      lease_ip: d.ip, lease_vlan: d.vlan, hostname: { titan: "nas", mars: "mars", ceres: "DESKTOP-KIDS", pluto: "LGwebOSTV", charon: "Chromecast", haumea: "roborock-vacuum-a75" }[d.name] || "",
      private: ["mercury", "vesta", "oberon"].includes(d.name), vendor: ["mercury", "vesta", "oberon"].includes(d.name) ? null : { titan: "Synology Incorporated", pluto: "LG Electronics", charon: "Google, Inc.", haumea: "Beijing Roborock Technology Co., Ltd." }[d.name] || null,
      lease_since: t - 3600 * (2 + d.ip.length % 7), current_ip: d.ip,
      ipv6: { titan: ["2001:db8:20::10", "fe80::102"], europa: ["2001:db8:30::123", "2001:db8:30::21", "fe80::103"] }[d.name] || [] }));
    for (const u of unknown) if (!devices.find(d => d.mac === u.mac))
      list.push({ mac: u.mac, name: "", vlan: u.vlan, ip: null, profile: "default", blocked: false, media: false, notes: "", known: false,
        online: true, lease_ip: u.ip, lease_vlan: u.vlan, hostname: u.hostname, lease_since: t - 900, current_ip: u.ip,
        private: !!u.private, vendor: u.private ? null : u.vendor || null, ipv6: u.ipv6 || [] });
    list.sort((a, b) => (a.known - b.known) || (a.name || a.mac).localeCompare(b.name || b.mac));
    return list;
  }
  function changes() {
    const msgs = [];
    const od = Object.fromEntries(committed.map(d => [d.mac, d])), nd = Object.fromEntries(devices.map(d => [d.mac, d]));
    for (const [m, d] of Object.entries(nd)) {
      if (!od[m]) msgs.push(`Add ${d.name} (${d.vlan}, ${d.profile})`);
      else if (JSON.stringify(od[m]) !== JSON.stringify(d)) msgs.push(`Edit ${d.name}: ${["name", "vlan", "ip", "profile", "dnsTier", "directDns", "groups", "media", "mediaServers", "mediaServer", "notes"].filter(k => JSON.stringify(od[m][k]) !== JSON.stringify(d[k])).join(", ")}`);
    }
    for (const [m, d] of Object.entries(od)) if (!nd[m]) msgs.push(`Remove ${d.name}`);
    const on = Object.fromEntries(networks0.map(n => [n.name, n])), nn = Object.fromEntries(networks.map(n => [n.name, n]));
    for (const [k, n] of Object.entries(nn)) {
      if (!on[k]) msgs.push(`Add network ${k} (VLAN ${n.vlan}, ${n.role})`);
      else if (JSON.stringify(on[k]) !== JSON.stringify(n)) msgs.push(`Edit network ${k}: ${["label", "vlan", "prefix", "ipv6", "role", "color", "access", "defaultProfile", "dnsTier"].filter(f => JSON.stringify(on[k][f]) !== JSON.stringify(n[f])).join(", ")}`);
    }
    for (const k of Object.keys(on)) if (!nn[k]) msgs.push(`Remove network ${k}`);
    for (const key of new Set([...Object.keys(dnsTiers0), ...Object.keys(dnsTiers)])) {
      if (JSON.stringify(dnsTiers[key]) !== JSON.stringify(dnsTiers0[key])) msgs.push(
        `${!dnsTiers[key] ? "Remove" : !dnsTiers0[key] && !dnsPresets[key] ? "Add" : "Edit"} DNS profile ${key}`);
    }
    if (JSON.stringify(qos) !== JSON.stringify(qos0)) msgs.push("Change qos settings");
    if (JSON.stringify(upnp) !== JSON.stringify(upnp0)) msgs.push("Change upnp settings");
    for (const app of discoveryApps) {
      const was = discoveryApps0.find(x => x.id === app.id);
      if (JSON.stringify(was) !== JSON.stringify(app)) msgs.push(`${was ? "Edit" : "Add"} discovery app ${app.name}`);
    }
    for (const app of discoveryApps0) if (!discoveryApps.some(x => x.id === app.id)) msgs.push(`Remove discovery app ${app.name}`);
    for (const s of discoveryAll()) {
      const a = discovery0[s.id] || { enabled: false, networks: [] }, b = discovery[s.id] || { enabled: false, networks: [] };
      if (a.enabled !== b.enabled) msgs.push(`Turn ${b.enabled ? "on" : "off"} ${s.name} discovery`);
      else if (b.enabled && JSON.stringify(a.networks) !== JSON.stringify(b.networks)) msgs.push(`Change ${s.name} discovery networks`);
    }
    if (mdnsOn !== mdnsOn0) msgs.push(`Turn ${mdnsOn ? "on" : "off"} mDNS reflection`);
    for (const n of Object.keys({ ...drivers0, ...drivers })) {
      const a = JSON.stringify(drivers0[n] || null), b = JSON.stringify(drivers[n] || null);
      if (a === b) continue;
      const was = (drivers0[n] || {}).enabled, now = (drivers[n] || {}).enabled;
      msgs.push(was !== now && now !== undefined ? `${now ? "Enable" : "Disable"} driver ${n}` : `Change driver ${n} settings`);
    }
    const oh = Object.fromEntries(hardware0.map(d => [d.id, d])), nh = Object.fromEntries(hardware.map(d => [d.id, d]));
    for (const [k, d] of Object.entries(nh)) {
      if (!oh[k]) msgs.push(`Add ${d.kind} ${d.label}`);
      else if (JSON.stringify(oh[k]) !== JSON.stringify(d)) msgs.push(`Edit ${d.kind} ${d.label}`);
    }
    for (const [k, d] of Object.entries(oh)) if (!nh[k]) msgs.push(`Remove ${d.kind} ${d.label}`);
    const p0 = Object.fromEntries(profiles0.map(x => [x.name, x])), p1 = Object.fromEntries(profiles.map(x => [x.name, x]));
    for (const k of Object.keys(p1)) { if (!p0[k]) msgs.push(`Add filtering profile ${k}`); else if (JSON.stringify(p0[k]) !== JSON.stringify(p1[k])) msgs.push(`Edit filtering profile ${k}`); }
    for (const k of Object.keys(p0)) if (!p1[k]) msgs.push(`Remove filtering profile ${k}`);
    const pr0 = Object.fromEntries(printing0.printers.map(x => [x.name, x])), pr1 = Object.fromEntries(printing.printers.map(x => [x.name, x]));
    for (const k of Object.keys(pr1)) { if (!pr0[k]) msgs.push(`Add printer ${k}`); else if (JSON.stringify(pr0[k]) !== JSON.stringify(pr1[k])) msgs.push(`Edit printer ${k}`); }
    for (const k of Object.keys(pr0)) if (!pr1[k]) msgs.push(`Remove printer ${k}`);
    if (JSON.stringify(printing0.drivers) !== JSON.stringify(printing.drivers)) msgs.push("Printer drivers: " + printing.drivers.join(", "));
    for (const [id, m] of Object.entries(SCAT.services)) { const a = svcOn(id, svcOver0), b = svcOn(id);
      if (a !== b) msgs.push(`${b ? "Turn on" : "Turn off"} ${m.label}`); else if ((svcOver0[id] ?? null) !== (svcOver[id] ?? null)) msgs.push(svcOver[id] === undefined ? `${m.label}: follow site.nix` : `${m.label}: pin ${b ? "on" : "off"}`); }
    if (JSON.stringify(lwState0) !== JSON.stringify(lwState)) msgs.push(Object.keys(lwState).length ? "Change AI log triage settings" : "AI log triage: back to defaults");
    if (JSON.stringify(maint0) !== JSON.stringify(maint)) msgs.push(maint.rebootWindow.enabled ? `Reboot window: ${maint.rebootWindow.days.join(", ")} ${maint.rebootWindow.time}` : "Reboot window off");
    if (restrictUnnamed !== restrictUnnamed0) msgs.push(`Restrict unnamed devices: ${restrictUnnamed ? "on" : "off"}`);
    return msgs.concat(remoteChanges(), firewallChanges());
  }
  const tin = (rate, sent, avg, peak, drops, ecn) => ({ threshold_rate: rate, sent_bytes: sent, sent_packets: Math.round(sent / 900), drops, ecn_mark: ecn, ack_drops: 0, peak_delay_us: peak, avg_delay_us: avg, base_delay_us: 6, sparse_flows: 2, bulk_flows: 1, backlog_bytes: 0 });

  // Public, deliberately fake fixture; never use as a real credential.
  const phone = { user: "demo-phone", password: "DEMO-ONLY-NOT-A-REAL-PASSWORD" };
  // Notification history, newest first: a few flares, enough aurora and photon to page
  let retention = { days: 7, maxPerTopic: 1000 };
  const note = (age, title, message, priority = 3) => ({ time: now0 - age, title, message, priority });
  const filler = (count, first, every, title, message, priority) =>
    Array.from({ length: count }, (_, i) => note(first + i * every, `${title} #${count - i}`, message, priority));
  const notifications = {
    flare: [
      note(3600 * 3, "helios: critical log events", "kernel: heliopause-trap: IN=iot SRC=10.202.0.104 DST=10.202.0.1 PROTO=TCP DPT=22", 5),
      note(86400 * 2, "helios: critical log events", "r8152 2-1:1.0 trunk0: USB disconnect, device number 3", 5),
      note(86400 * 3, "helios: recurring log warning", ["The family DNS filter keeps failing to reach its upstream resolver; lookups from that network may be slow.", "",
        ...[...Array(9)].map((_, i) => `adguardhome-family.service: #/#/# #:#:#.# [error] dnsproxy: upstream https://dns${i}.example.com/dns-query failed to exchange ;example.org. IN A err="i/o timeout"  (${5 + i} times in 3 checks)`),
        "kea-dhcp#-server.service: Failed to start Kea <b>DHCPv#</b> Server.  (3 times in 3 checks)"].join("\n"), 4),
    ],
    aurora: [
      note(600, "Test from helios", "This is a test aurora notification from HeliOS."),
      note(3600 * 2, "helios: notable log events", "kernel: heliopause-knock: IN=iot SRC=10.202.0.104 DST=10.202.0.1 PROTO=TCP DPT=80"),
      note(3600 * 6 - 187, "Internet is back", "helios: internet was down for 3m 7s (from 16:11)."),
      note(3600 * 20, "helios: medium log warning", "kea-dhcp4-server reported repeated DHCPDECLINE messages from one IoT device — likely an IP conflict."),
      ...filler(120, 3600 * 21, 3600, "helios: notable log events", "Example log line sent to Aurora by a mute.", 3),
    ],
    logwatch: filler(60, 900, 3600, "helios: Log AI check", "Nothing unusual.", 2),
  };
  function solctl(args, stdin) {
    const [cmd, ...rest] = args;
    const t = T();
    switch (cmd) {
      case "status": {
        const list = devicesOut();
        const counts = Object.fromEntries(networks.map(n => [n.name, 0]));
        list.filter(d => d.online).forEach(d => counts[d.lease_vlan]++);
        return { ok: true, hostname: "helios", domain: "home.arpa", timeZone: tzOut(), reservedNames: ["helios", "heliosphere"], firewall: { policy: true, demo: true },
          solarWind: { enabled: true, exposure: "proxy", url: "https://alerts.example.com", configured: true }, uptime: 86400 * 6 + 3600 * 4 + 1260, load: [0.42, 0.37, 0.31], memory: { total: 8.2e9, used: 3.1e9 },
          wan: { ifname: "wan", up: true, ipv4: "192.0.2.201/24", ipv6: "2001:db8:ffff::1/128", gateway: "192.0.2.1" },
          uplink: { state: "up", since: outages[2].up_at, last_outage: outages[2], outages_24h: 1 },
          vlans: networks.map(n => ({ name: n.name, id: n.vlan, gateway: `${n.prefix}.1`, clients: counts[n.name] || 0 })),
          devices: { total: list.length, new: list.filter(d => !d.known).length, named: devices.length, blocked: devices.filter(d => d.blocked).length },
          services: [["kea-dhcp4-server", "DHCP"], ["adguardhome", "Magnetosphere (DNS filter)"], ["nftables", "Heliopause (firewall)"], ["helios-sqm", "QoS"], ["miniupnpd", "UPnP"], ["chronyd", "NTP"],
            ["tailscaled", "Tailscale (admin exit)"], ["container@heliosphere", "Heliosphere (family exit)"], ["ntfy-sh", "Notifications (ntfy)"], ["cups", "Printing"], ["llama-cpp", "Log AI"],
            ["logwatch.timer", "Log watcher"], ["helios-uplink.timer", "Outage monitor"], ["helios-backup.timer", "Config backup"]].map(([u, l]) => ({
            unit: u, label: l, loaded: true, ...(u === "llama-cpp" ? { active: "inactive", sub: "idle between runs", idle: true }   // runs only during each logwatch run
              : { active: "active", sub: u.endsWith(".timer") ? "waiting" : u === "nftables" || u === "helios-sqm" ? "exited" : "running" }) })),
          qos, upnp: { ...upnp, mappings: 3 }, tailscale: { enabled: true, state: "Running", tag: "tag:helios", online: true, name: "helios", ips: ["100.64.0.7"], peers_online: 6, peers: 9 },
          pending: changes().length > 0, apply };
      }
      case "firewall-policy": return { ok: true, ...firewallView() };
      case "discovery-relay": return discoveryView();
      case "discovery-relay-set": return editDiscovery(JSON.parse(rest[0]));
      case "firewall-policy-set": return editFirewall(JSON.parse(rest[0]));
      case "port-forwards": return portForwardsView();
      case "port-forward-set": return editPortForward(JSON.parse(rest[0]));
      case "networks": return { ok: true, networks: networks.map(netView), roles: CAT.roles, access: CAT.access, wanVlan: 10, dns: dnsSettings() };
      case "network-set": {
        const d = JSON.parse(rest[0]), from = d.from || d.name, old = networks.find(n => n.name === from);
        if (!/^[a-z][a-z0-9]{0,11}$/.test(d.name)) return { ok: false, error: "network name: 1-12 lowercase letters/digits, starting with a letter (it becomes the interface name)" };
        const others = networks.filter(n => n !== old), vlan = Number(d.vlan);
        if (!(vlan >= 2 && vlan <= 4094) || vlan === 10) return { ok: false, error: "VLAN id must be 2-4094 and not 10 (the WAN VLAN)" };
        for (const n of others) {
          if (n.name === d.name) return { ok: false, error: `network '${d.name}' already exists` };
          if (n.vlan === vlan) return { ok: false, error: `VLAN ${vlan} is already used by ${n.name}` };
          if (n.prefix === d.prefix) return { ok: false, error: `subnet ${d.prefix}.0/24 is already used by ${n.name}` };
        }
        if (!/^10\.\d{1,3}\.\d{1,3}$|^192\.168\.\d{1,3}$|^172\.(1[6-9]|2\d|3[01])\.\d{1,3}$/.test(d.prefix || "")) return { ok: false, error: "subnet must be the first three octets of a private /24, e.g. 10.70.0" };
        const base = CAT.roles[d.role].access, acc = {};
        for (const [k, v] of Object.entries(d.access || {})) if (JSON.stringify(v) !== JSON.stringify(base[k])) acc[k] = v;
        const nn = { name: d.name, label: d.label || d.name, vlan, prefix: d.prefix, ipv6: d.ipv6 || null, role: d.role };
        const dp = "defaultProfile" in d ? d.defaultProfile : old?.role !== "mgmt" ? old?.defaultProfile : null;
        if (d.role === "mgmt" && d.defaultProfile != null)
          return { ok: false, error: "the management network does not support a default filtering profile" };
        if (d.role !== "mgmt" && dp) {
          if (!profiles.some(x => x.name === dp)) return { ok: false, error: `unknown profile '${dp}'` };
          nn.defaultProfile = dp;
        }
        if (d.color) nn.color = d.color;
        if (Object.keys(acc).length) nn.access = acc;
        if (![...others, nn].some(n => access(n).admin)) return { ok: false, error: "at least one network must keep admin access, or you'd lock yourself out" };
        let selectedTier = "dnsTier" in d ? d.dnsTier : old?.dnsTier;
        if (d.newDnsTier) {
          const saved = saveDemoTier({ ...d.newDnsTier, create: true });
          if (!saved.ok) return saved;
          selectedTier = d.newDnsTier.id;
        }
        if (selectedTier) nn.dnsTier = selectedTier;
        if (old) {
          devices.forEach(x => { if (x.vlan === from) { x.vlan = d.name; if (old.prefix !== d.prefix) x.ip = `${d.prefix}.${x.ip.split(".")[3]}`; } });
          networks[networks.indexOf(old)] = nn;
        } else networks.push(nn);
        return { ok: true, network: netView(nn), dirty: true };
      }
      case "network-remove": {
        const used = devices.filter(x => x.vlan === rest[0]).map(x => x.name);
        if (used.length) return { ok: false, error: `move or forget its devices first: ${used.slice(0, 5).join(", ")}` };
        const restN = networks.filter(n => n.name !== rest[0]);
        if (!restN.some(n => access(n).admin)) return { ok: false, error: "that's the last admin network — removing it would lock you out" };
        networks = restN; return { ok: true, dirty: true };
      }
      case "detect": detected.time = Math.floor(t); return new Promise(res => setTimeout(() => res({ ok: true, ...detected }), 900));
      case "aethon": {
        const [action, id] = rest, ap = hardware.find(d => d.id === id && d.kind === "ap");
        if (!ap) return {ok: false, error: "Select an AP"};
        if (action === "forget") { demoPaired.delete(id); demoWritable.delete(id); delete demoWrite[id]; delete demoPending[id]; return {ok: true}; }
        if (action === "prepare") {
          let d = {}; try { d = JSON.parse(stdin || "{}"); } catch (e) { return {ok: false, error: "Expected JSON on stdin"}; }
          if (!/^10\.\d+\.\d+\.\d+$/.test(d.address || "")) return {ok: false, error: "AP must have an address on an applied LAN network"};
          demoPending[id] = {address: d.address, port: d.port, arch: d.arch};
          // Synthetic command shape only: placeholder hash and verifier, no real release asset.
          const command = `sh -c 'set -eu; umask 077; f=/tmp/aethon.$$; u=https://github.com/helios-router/aethon/releases/download/v0.0.0-demo/aethon-${d.arch}; curl -fsSL "$u" -o "$f"; printf "%s  %s\\n" ${"0".repeat(64)} "$f" | sha256sum -c - >/dev/null; "$f" setup --verifier ${"0".repeat(64)} --replace --start --boot /jffs/aethon 10.99.0.1 ${d.address}:${d.port}'`;
          return {ok: true, command, release: "v0.0.0-demo", address: d.address, port: d.port};
        }
        if (action === "pair") {
          let d = {}; try { d = JSON.parse(stdin || "{}"); } catch (e) { return {ok: false, error: "Expected JSON on stdin"}; }
          if (Object.keys(d).join() === "pin" && !demoPending[id]) return {ok: false, error: "No setup command is waiting for this AP. Choose Set up first."};
          if (!/^[0-9a-f]{64}$/.test(d.pin || "")) return {ok: false, error: "pin must be 64 lowercase hexadecimal characters"};
          delete demoPending[id]; demoPaired.add(id); return {ok: true, ...demoAethon(ap)};
        }
        if (action === "survey" && demoPaired.has(id)) { demoStale.delete(id); return {ok: true, ...demoAethon(ap)}; }
        if (["plan", "stage", "check", "confirm", "rollback", "rename"].includes(action) && demoPaired.has(id)) return demoAethonWrite(action, id, stdin);
        return {ok: false, error: "Demo agent is read-only"};
      }
      case "hardware": {
        const dr = Object.entries(DRV.drivers).map(([name, c]) => ({ name, label: c.label, desc: c.desc, enabled: !!c.always || drvOn(name), always: !!c.always, builtin: !!c.builtin,
          capabilities: c.capabilities, kinds: c.kinds, settings: name === "nut" ? (({ enabled, ...r }) => ({ ...NUT0, ...r }))(drivers.nut || {}) : {} }));
        const ups = {}, checklists = {};
        for (const d of hardware) {
          if (d.kind === "ups") ups[d.id] = drvOn("nut") ? { status: "OL", charge: 100, runtime: 1260, load: 18, model: "Back-UPS ES 700G", raw: { "ups.status": "OL" } }
            : { status: null, charge: null, runtime: null, load: null, model: null, raw: {} };
          if (d.driver === "manual") checklists[d.id] = checklist(d);
        }
        return { ok: true, catalog: { upsVendors: DRV.upsVendors, nutDefaults: NUT0 }, drivers: dr, devices: hardware, aethon: Object.fromEntries(hardware.filter(d => d.kind === "ap").map(d => [d.id, demoPaired.has(d.id) ? (demoStale.has(d.id) ? {paired: true, health: "stale", surveyedAt: Math.floor(T()) - 600, writeSupported: false, transactionStatus: "unavailable", assignments: []} : demoAethon(d)) : {paired: false, ...(demoPending[d.id] ? {pending: demoPending[d.id]} : {})}])), radius: {enabled: false, running: false}, detected, suggestions: suggestions(), ups, checklists,
          security: { ok: true, time: Math.floor(t - 86400 * 3), total: 7, critical: 0, high: 1, medium: 4, low: 2, top: [
            { name: "openssh", version: "9.7p1", cve: "CVE-2024-6387", score: 8.1 }, { name: "curl", version: "8.6.0", cve: "CVE-2024-2398", score: 5.3 },
            { name: "glibc", version: "2.39", cve: "CVE-2024-2961", score: 5.5 }, { name: "libxml2", version: "2.12.5", cve: "CVE-2024-25062", score: 5.5 },
            { name: "sqlite", version: "3.45.1", cve: "CVE-2024-0232", score: 4.7 }] }, dirty: changes().length > 0 };
      }
      case "driver-set": {
        const d = JSON.parse(rest[0]), { name, ...set } = d;
        if (!DRV.drivers[name]) return { ok: false, error: `unknown driver '${name}'` };
        if (typeof set.enabled !== "boolean") return { ok: false, error: "enabled must be true or false" };
        if (DRV.drivers[name].always && !set.enabled) return { ok: false, error: `the ${name} driver is always on` };
        if (name === "nut") {
          const sh = set.shutdown || NUT0.shutdown, sv = set.server || NUT0.server;
          if (!Number.isInteger(sh.charge) || sh.charge < 1 || sh.charge > 100) return { ok: false, error: "shutdown.charge must be 1-100" };
          if (!Number.isInteger(sh.runtime) || sh.runtime < 0) return { ok: false, error: "shutdown.runtime must be 0 or more seconds" };
          if (sv.enabled && !sv.networks.length) return { ok: false, error: "choose at least one network to share the UPS with" };
          if (!sv.networks.every(n => networks.some(x => x.name === n))) return { ok: false, error: "unknown network in server.networks" };
          set.shutdown = sh; set.server = sv;
        }
        drivers[name] = set;
        return { ok: true, driver: { name, ...set }, dirty: true };
      }
      case "hardware-set": {
        const d = JSON.parse(rest[0]), from = d.from || d.id; delete d.from;
        const others = hardware.filter(x => x.id !== from), err = validHw(d, others);
        if (err) return { ok: false, error: err };
        const i = hardware.findIndex(x => x.id === from);
        if (i >= 0) hardware[i] = d; else hardware.push(d);
        if (d.kind === "ups" && !drvOn("nut")) drivers.nut = { ...(drivers.nut || {}), enabled: true, shutdown: NUT0.shutdown, server: NUT0.server };
        return { ok: true, device: d, dirty: true };
      }
      case "hardware-remove": {
        const i = hardware.findIndex(x => x.id === rest[0]);
        if (i < 0) return { ok: false, error: `no device '${rest[0]}'` };
        hardware.splice(i, 1); return { ok: true, dirty: true };
      }
      case "key-upgrades": {
        const wg = remote.ingress.wireguard, old = wg.peers.filter(p => !p.psk).map(p => ({ name: p.name, ip: p.ip }));
        const ov = remote.ingress.openvpn, oldOv = ov.clients.filter(c => !c.revoked && !c.tlsCryptV2).map(c => ({ name: c.name }));
        return { ok: true, items: [...(wg.enabled && old.length ? [{ id: "wireguard-psk", peers: old }] : []), ...(ov.enabled && oldOv.length ? [{ id: "openvpn", clients: oldOv }] : [])] };
      }
      case "remote": {
        const i = remote.ingress, t = T();
        return { ok: true, enabled: heliosphereOn && svcOn("remote", svcOver0), publicHost: "vpn.example.net", settings: JSON.parse(JSON.stringify(remote)), dirty: changes().length > 0,
          status: { tailscale: i.tailscale.enabled ? { online: true, ip: "100.64.0.8", state: "Running", tag: "tag:heliosphere" } : null,
            wireguard: i.wireguard.enabled ? { publicKey: serverKey, peers: i.wireguard.peers.map((p, k) => ({ name: p.name, ip: p.ip, lastHandshake: k ? null : Math.floor(t - 95), rx: k ? null : 41e6, tx: k ? null : 3.2e6 })) } : null,
            openvpn: i.openvpn.enabled ? { clients: i.openvpn.clients.map(c => ({ name: c.name, connected: false })) } : null,
            proxy: i.proxy.enabled ? { running: true } : null,
            egress: { mode: remote0.egress.mode, configured: remote0.egress.mode === "direct" || (remote0.egress.mode === "proxy" ? true : egressFiles[remote0.egress.mode]), up: true, publicIp: "192.0.2.201" } } };
      }
      case "remote-set": {
        const d = JSON.parse(rest[0]), next = JSON.parse(JSON.stringify(remote));
        for (const k of ["tailscale", "wireguard", "openvpn", "proxy"]) for (const [f, v] of Object.entries((d.ingress || {})[k] || {})) if (!["peers", "clients", "users"].includes(f)) next.ingress[k][f] = v;
        if (d.egress) { const { proxy, ...e } = d.egress; Object.assign(next.egress, e); if (proxy) next.egress.proxy = proxy; }
        const err = validRemote(next); if (err) return { ok: false, error: err };
        remote = next; return { ok: true, dirty: true };
      }
      case "remote-wg-add": {
        const name = rest[0], wg = remote.ingress.wireguard;
        if (!nameOk(name)) return { ok: false, error: "name must be lowercase letters, digits or dashes (max 32)" };
        if (wg.peers.some(p => p.name === name)) return { ok: false, error: `peer '${name}' already exists` };
        let n = 2; while (wg.peers.some(p => p.ip === `10.206.0.${n}`)) n++;
        if (n > 254) return { ok: false, error: "no free addresses left" };
        const ip = `10.206.0.${n}`;
        wg.peers.push({ name, publicKey: rnd(43) + "=", ip, psk: true });
        const config = `[Interface]\nPrivateKey = ${rnd(43)}=\nAddress = ${ip}/32\nDNS = 10.205.0.1\n\n[Peer]\nPublicKey = ${serverKey}\nPresharedKey = ${rnd(43)}=\nEndpoint = vpn.example.net:${wg.port}\nAllowedIPs = 0.0.0.0/0, ::/0\nPersistentKeepalive = 25\n`.replace(/\\n/g, "\n");
        return { ok: true, config, qrSvg: fakeQr(config), dirty: true };
      }
      case "remote-wg-renew": {
        const wg = remote.ingress.wireguard, p_ = wg.peers.find(x => x.name === rest[0]);
        if (!p_) return { ok: false, error: `no WireGuard peer '${rest[0]}'` };
        p_.publicKey = rnd(43) + "="; p_.psk = true;
        const allowed = wg.tunnel === "split" ? [...wg.lan.map(n => (networks.find(x => x.name === n) || {}).prefix + ".0/24"), "10.205.0.1/32"].join(", ") : "0.0.0.0/0";
        const config = `[Interface]\nPrivateKey = ${rnd(43)}=\nAddress = ${p_.ip}/32\nDNS = 10.205.0.1\n${wg.mtu ? `MTU = ${wg.mtu}\n` : ""}\n[Peer]\nPublicKey = ${serverKey}\nPresharedKey = ${rnd(43)}=\nEndpoint = vpn.example.net:${wg.port}\nAllowedIPs = ${allowed}\n${wg.keepalive ? `PersistentKeepalive = ${wg.keepalive}\n` : ""}`;
        return { ok: true, name: p_.name, ip: p_.ip, config, qrSvg: fakeQr(config), dirty: true };
      }
      case "remote-wg-rotate": case "remote-wg-import": {
        if (cmd === "remote-wg-import" && !/^[A-Za-z0-9+/]{43}=$/.test((stdin || "").trim())) return { ok: false, error: "that isn't a WireGuard private key (44 base64 characters)" };
        const prev = serverKey; serverKey = rnd(43) + "=";
        return { ok: true, publicKey: serverKey, previousPublicKey: prev, restarted: true };
      }
      case "remote-wg-remove": {
        const peers = remote.ingress.wireguard.peers, i = peers.findIndex(p => p.name === rest[0]);
        if (i < 0) return { ok: false, error: `no peer '${rest[0]}'` };
        peers.splice(i, 1); return { ok: true, dirty: true };
      }
      case "remote-ovpn-add": {
        const name = rest[0], ov = remote.ingress.openvpn;
        if (!nameOk(name)) return { ok: false, error: "name must be lowercase letters, digits or dashes (max 32)" };
        if (ov.clients.some(c => c.name === name)) return { ok: false, error: `client '${name}' already exists` };
        const serial = ovSerial();
        ov.clients.push({ name, serial, revoked: false, tlsCryptV2: true });
        return { ok: true, name, serial, config: ovConfig(ov), dirty: true };
      }
      case "remote-ovpn-renew": {
        const ov = remote.ingress.openvpn, c = ov.clients.find(x => x.name === rest[0] && !x.revoked);
        if (!c) return { ok: false, error: `no active OpenVPN client '${rest[0]}'` };
        c.serial = ovSerial(); c.tlsCryptV2 = true;
        return { ok: true, name: c.name, serial: c.serial, config: ovConfig(ov), dirty: true };
      }
      case "remote-ovpn-revoke": {
        const c = remote.ingress.openvpn.clients.find(x => x.name === rest[0]);
        if (!c) return { ok: false, error: `no client '${rest[0]}'` };
        c.revoked = true; return { ok: true, dirty: true };
      }
      case "remote-proxy-user": {
        const name = rest[0], pw = (stdin || "").replace(/[\r\n]+$/, ""), users = remote.ingress.proxy.users;
        if (!nameOk(name)) return { ok: false, error: "name must be lowercase letters, digits or dashes (max 32)" };
        if (pw.length < 16) return { ok: false, error: "the password must be at least 16 characters" };
        if (!users.includes(name)) users.push(name);
        return { ok: true, dirty: true };
      }
      case "remote-proxy-user-remove": {
        const px = remote.ingress.proxy, i = px.users.indexOf(rest[0]);
        if (i < 0) return { ok: false, error: `no user '${rest[0]}'` };
        if (px.enabled && px.users.length === 1) return { ok: false, error: "the proxy is on and needs at least one user; turn it off first" };
        px.users.splice(i, 1); return { ok: true, dirty: true };
      }
      case "remote-egress-upload": {
        const kind = rest[0], text = stdin || "";
        if (!(kind in egressFiles)) return { ok: false, error: "kind must be wireguard, openvpn or auth" };
        if (kind === "wireguard" && !(/\[Interface\]/.test(text) && /\[Peer\]/.test(text))) return { ok: false, error: "that doesn't look like a wg-quick config (needs [Interface] and [Peer])" };
        if (kind === "openvpn" && !/^\s*remote\s+\S+/m.test(text)) return { ok: false, error: "that doesn't look like an .ovpn file (no 'remote' line)" };
        if (kind === "auth" && !text.trim()) return { ok: false, error: "empty login" };
        const hooks = text.split("\n").filter(l => /^\s*(DNS|PostUp|PreUp|PostDown|PreDown|up|down|script-security)\b/i.test(l)).length;
        egressFiles[kind] = true; return { ok: true, kind, removedLines: hooks };
      }
      case "remote-egress-clear": {
        const kind = rest[0];
        if (!(kind in egressFiles)) return { ok: false, error: "kind must be wireguard, openvpn or auth" };
        if (kind === remote.egress.mode || kind === remote0.egress.mode) return { ok: false, error: `the way out is set to ${kind}; switch to Direct first` };
        egressFiles[kind] = false; return { ok: true };
      }
      case "restrict-unnamed": restrictUnnamed = rest[0] === "on"; return { ok: true, dirty: true };
      case "devices": {
        const qn = networks.filter(n => access(n).quarantine).map(n => n.name), armed = restrictUnnamed && devices.some(d => access(networks.find(n => n.name === d.vlan) || networks[0]).admin);
        return { ok: true, devices: devicesOut().map(d => ({ ...d, restricted: armed && !d.known && qn.includes(d.lease_vlan || d.vlan) })), dirty: changes().length > 0,
          firewallGroups: firewallGroups(),
          dns: { deviceOverrides: true, directDns: true, tiers: { ...dnsPresets, ...dnsTiers },
            networkTiers: Object.fromEntries(networks.map(n => [n.name, n.dnsTier || dnsSite[n.name] || "default"])) },
          restrictUnnamed: { enabled: restrictUnnamed, armed, waitingForAdmin: restrictUnnamed && !armed, networks: qn }, profiles: profiles.map(({ name, label, desc }) => ({ name, label, desc })) };
      }
      case "profiles": return { ok: true, settings: PCAT.settings, dirty: changes().length > 0,
        adguard: { reachable: true, configured: true, version: "v0.107.63", protection: true, services: AG_SERVICES },
        profiles: profiles.map(p_ => ({ ...p_, devices: devices.filter(d => (d.profile || "default") === p_.name).map(d => d.name), networks: networks.filter(n => n.defaultProfile === p_.name).map(n => n.name) })) };
      case "profile-set": {
        const d = JSON.parse(rest[0]), from = d.from || d.name, old = d.from ? profiles.find(x => x.name === d.from) : undefined;
        if (!/^[a-z][a-z0-9-]{0,31}$/.test(d.name || "")) return { ok: false, error: "profile id: lowercase letters, digits and dashes, starting with a letter (max 32)" };
        if (profiles.some(x => x.name === d.name && x !== old)) return { ok: false, error: `there is already a profile '${d.name}'` };
        const np = { name: d.name, label: (d.label || d.name).trim(), desc: (d.desc || "").trim() };
        for (const k of ["global", "filtering", "safeBrowsing", "parental", "safeSearch", "youtubeRestricted"]) np[k] = !!d[k];
        np.blockedServices = [...new Set(d.blockedServices || [])].sort();
        if (old) { profiles[profiles.indexOf(old)] = np; if (from !== d.name) { devices.forEach(x => { if (x.profile === from) x.profile = d.name; }); networks.forEach(n => { if (n.defaultProfile === from) n.defaultProfile = d.name; }); } }
        else profiles.push(np);
        return { ok: true, profile: np, dirty: true };
      }
      case "profile-remove": {
        const users = devices.filter(d => (d.profile || "default") === rest[0]).map(d => d.name).concat(networks.filter(n => n.defaultProfile === rest[0]).map(n => `network ${n.name}`));
        if (users.length) return { ok: false, error: `still in use by ${users.slice(0, 5).join(", ")}: pick another profile for them first` };
        if (profiles.length === 1) return { ok: false, error: "keep at least one profile" };
        profiles = profiles.filter(x => x.name !== rest[0]); return { ok: true, dirty: true };
      }
      case "adguard-sync": return { ok: true, message: `Magnetosphere (AdGuard): 0 added, ${devices.length + networks.filter(n => n.defaultProfile).length} updated, 0 removed` };
      case "device-set": {
        const d = JSON.parse(rest[0]);
        if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(d.name)) return { ok: false, error: "name must be lowercase letters, digits or dashes (max 32)" };
        let ex = devices.find(x => x.mac === d.mac);
        const net = { trusted: "10.200.0", family: "10.201.0", iot: "10.202.0", strict: "10.203.0", mgmt: "10.204.0" }[d.vlan];
        let ip = ex && ex.vlan === d.vlan ? ex.ip : null;
        for (let i = 20; !ip && i < 100; i++) if (!devices.find(x => x.ip === `${net}.${i}`)) ip = `${net}.${i}`;
        const media = !!(d.media ?? ex?.media) && !access(networks.find(n => n.name === d.vlan)).admin;
        const nd = { ...ex, mac: d.mac, name: d.name, vlan: d.vlan, ip, profile: d.profile, blocked: ex ? ex.blocked : false, media, notes: d.notes || "" };
        if (Array.isArray(d.groups)) nd.groups = [...d.groups];
        if (d.directDns === "inherit") delete nd.directDns;
        else if (Object.hasOwn(d, "directDns")) nd.directDns = d.directDns;
        if (d.dnsTier === null) delete nd.dnsTier;
        else if (Object.hasOwn(d, "dnsTier")) {
          if (!Object.hasOwn({ ...dnsPresets, ...dnsTiers }, d.dnsTier)) return { ok: false, error: "unknown DNS profile" };
          nd.dnsTier = d.dnsTier;
        }
        if (!media || d.mediaServers === null) delete nd.mediaServers;
        else if (Array.isArray(d.mediaServers)) {
          if (!d.mediaServers.length) return { ok: false, error: "pick at least one media server, or allow all of them" };
          nd.mediaServers = [...d.mediaServers];
        }
        if (d.mediaServer && !d.mediaServer.tcp.length && !d.mediaServer.udp.length) return { ok: false, error: "a media server needs at least one port" };
        if (d.mediaServer) nd.mediaServer = d.mediaServer;
        else if (Object.hasOwn(d, "mediaServer")) delete nd.mediaServer;
        if (ex) devices[devices.indexOf(ex)] = nd;
        else devices.push(nd);
        return { ok: true, device: nd, dirty: true };
      }
      case "device-remove": { const i = devices.findIndex(x => x.mac === rest[0]); devices.splice(i, 1); return { ok: true }; }
      case "block": { const d = devices.find(x => x.mac === rest[0]); d.blocked = rest[1] === "on"; const c = committed.find(x => x.mac === d.mac); if (c) c.blocked = d.blocked; return { ok: true, blocked: d.blocked, live: true, dirty: false }; }
      case "settings-set": {
        for (let i = 0; i < rest.length; i += 2) {
          const [k, v] = [rest[i], rest[i + 1]];
          if (k === "--qos") qos = { ...qos, enabled: v === "on" };
          if (k === "--down") qos = { ...qos, down: v };
          if (k === "--up") qos = { ...qos, up: v };
          if (k === "--upnp") upnp = { enabled: v === "on" };
        }
        return { ok: true };
      }
      case "pending": { const c = changes(); return { ok: true, dirty: c.length > 0, changes: c, apply }; }
      case "discard": resetFirewallDraft(); dnsTiers = { ...dnsTiers0 }; restrictUnnamed = restrictUnnamed0; maint = JSON.parse(JSON.stringify(maint0)); lwState = JSON.parse(JSON.stringify(lwState0)); svcOver = { ...svcOver0 }; printing = JSON.parse(JSON.stringify(printing0)); devices.length = 0; committed.forEach(d => devices.push({ ...d })); profiles = JSON.parse(JSON.stringify(profiles0)); networks = JSON.parse(JSON.stringify(networks0)); qos = { ...qos0 }; upnp = { ...upnp0 }; discovery = structuredClone(discovery0); discoveryApps = structuredClone(discoveryApps0); mdnsOn = mdnsOn0; drivers = JSON.parse(JSON.stringify(drivers0)); hardware = JSON.parse(JSON.stringify(hardware0)); remote = JSON.parse(JSON.stringify(remote0)); return { ok: true };
      case "apply-start":
        if (["running", "confirm"].includes(apply.state)) return { ok: false, error: "Apply already in progress." };
        if (forwardConflict()) return { ok: false, ...forwardConflict() };
        apply = { state: "running", started: t, changes: changes() };
        setTimeout(() => {
          firewallActive = structuredClone(firewallDraft);
          apply = { ...apply, state: "confirm", deadline: T() + 120 };
        }, 2500);
        return { ok: true };
      case "apply-status": {
        const warning = "warning: Git tree '/etc/nixos' is dirty";
        const log = apply.kind === "release" ? [
          "[20:01:10] Building NixOS 26.11 … (the router keeps running 26.05, and nothing is installed yet)", "building the system configuration...",
          "copying path '/nix/store/3v8q…-linux-6.18.9' from 'https://cache.nixos.org'...",
          ...(apply.state === "running" ? [] : ["[20:24:51] NixOS 26.11 is ready. Restart into it when a few minutes without internet are fine."])] : apply.kind === "update" ? [
          "[10:41:02] nixos-rebuild test … (the router runs the update but still boots the old HeliOS until you confirm)", "building the system configuration...",
          warning, "warning: Git tree '/another/flake' is dirty",
          "activating the configuration...", "setting up /etc...", "restarting the following units: kea-dhcp4-server.service, nftables.service",
          ...(apply.state === "confirm" ? ["[10:42:15] Applied. Waiting for confirmation (auto-rollback in 120s)."] : [])] : [
          "[10:41:02] nixos-rebuild switch …", "building the system configuration...", "these 4 derivations will be built:",
          "  /nix/store/9xk2…-kea-dhcp4.conf.drv", "  /nix/store/1mfa…-nftables-rules.drv", "  /nix/store/q8c1…-hosts.drv", "  /nix/store/vz0d…-nixos-system-helios-25.11.drv",
          "activating the configuration...", "setting up /etc...", "reloading the following units: nftables.service", "restarting the following units: kea-dhcp4-server.service",
          ...(apply.state === "confirm" ? ["[10:41:39] Syncing AdGuard client profiles …", "[10:41:39] Magnetosphere (AdGuard): 1 added, 15 updated, 0 removed", "[10:41:39] Applied. Waiting for confirmation (auto-rollback in 120s)."] : [])];
        return { ok: true, log,
          apply: { ...apply, remaining: apply.deadline ? Math.max(0, apply.deadline - T()) : undefined },
          expectedDirtyWarning: ["running", "confirm"].includes(apply.state) ? warning : undefined };
      }
      case "update-status": {
        // a check "runs" for about 4 s, one nix log line at a time
        const CHECK_LOG = ["$ nix flake archive --json", "copying '/nix/store/4f1c…-source' to the store", "$ nix flake update helios",
          "downloading 'https://api.github.com/repos/helios-router/helios/commits/HEAD'", "downloading 'https://github.com/helios-router/helios/archive/9d3b7a1c.tar.gz'",
          "Found 9d3b7a1. Fetching it …", "$ nix flake archive --json", "Update available: 9d3b7a1, 3 changelog entries."];
        const run = heliosUpdate.checkRun;
        if (run && run.state === "running" && t - run.started >= 4) {
          heliosUpdate = { ...heliosUpdate, checked: Math.floor(t), available: UPDATE_TO, entries: UPDATE_ENTRIES, truncated: false, checkRun: { ...run, state: "done", finished: t } };
        }
        const now = heliosUpdate.checkRun;
        const log = now && now.state === "running" ? CHECK_LOG.slice(0, 1 + Math.floor((t - now.started) * 2)).map(l => `[10:41:0${Math.min(9, Math.floor(t - now.started))}] ${l}`) : [];
        return { ok: true, supported: true, ...heliosUpdate, log,
          release: { ...nixos, progress: apply.kind === "release" && ["running", "ready", "restarting", "confirm", "returning"].includes(apply.state) ? { state: apply.state, ...apply.release } : null, target: nixos.target && { ...nixos.target, checked: !!heliosUpdate.checked } } };
      }
      case "update-check-start":
        if (["running", "confirm"].includes(apply.state)) return { ok: false, error: `an apply is already ${apply.state}` };
        heliosUpdate = { ...heliosUpdate, checkRun: { state: "running", started: t, finished: null, error: null } };
        return { ok: true, state: "running" };
      case "update": {
        if (["running", "confirm"].includes(apply.state)) return { ok: false, error: `an apply is already ${apply.state}` };
        if (rest[0] === "--check") {
          heliosUpdate = { ...heliosUpdate, checked: Math.floor(t), available: UPDATE_TO, entries: UPDATE_ENTRIES, truncated: false };
          return { ok: true, ...heliosUpdate };
        }
        if (changes().length) return { ok: false, error: "apply or discard the pending settings changes first" };
        if (!heliosUpdate.available) return { ok: true, state: "current", ...heliosUpdate };
        if (rest[0] === "--rev" && !heliosUpdate.available.rev.startsWith(rest[1])) return { ok: false, error: "the update available now is not the one you reviewed: check again" };
        apply = { state: "running", kind: "update", started: t, changes: [`Update HeliOS ${heliosUpdate.current.rev.slice(0, 7)} → ${UPDATE_TO.rev.slice(0, 7)}`] };
        setTimeout(() => { apply = { ...apply, state: "confirm", deadline: T() + 120 }; }, 2500);
        return { ok: true, state: "running", changes: apply.changes };
      }
      case "release-upgrade":
        if (["running", "confirm", "ready", "restarting", "returning"].includes(apply.state)) return { ok: false, error: `an apply is already ${apply.state}` };
        if (changes().length) return { ok: false, error: "apply or discard the pending settings changes first" };
        if (!rest.includes("--accept-risks") || !rest.includes("--on-site")) return { ok: false, error: "read the risks first" };
        apply = { kind: "release", started: t, changes: ["Upgrade NixOS 26.05 → 26.11"], release: { from: "26.05", to: "26.11" } };
        return releaseStep("running", "Starting…", { state: "ready", message: "NixOS 26.11 is ready to start" });
      case "release-restart":
        if (apply.kind !== "release" || apply.state !== "ready") return { ok: false, error: "no NixOS release is ready to start" };
        return releaseStep("restarting", "Restarting into NixOS 26.11", { state: "confirm", message: "NixOS 26.11 is running. Keep it, or go back" });
      case "confirm": if (apply.kind === "release") {
          nixos = { current: "26.11", reason: null, eol: nixos.target.eol, daysLeft: 220, support: "ok", blocked: false, target: null };
          apply = { ...apply, state: "done", message: "Upgraded to NixOS 26.11" }; return { ok: true, state: "done" };
        }
        if (apply.kind === "update") {
          heliosUpdate = { current: heliosUpdate.available, available: null, checked: heliosUpdate.checked, entries: [], checkRun: heliosUpdate.checkRun };
          apply = { state: "done", kind: "update" }; return { ok: true };
        }
        firewallApplied = firewallActive; dnsTiers0 = { ...dnsTiers }; restrictUnnamed0 = restrictUnnamed; maint0 = JSON.parse(JSON.stringify(maint)); lwState0 = JSON.parse(JSON.stringify(lwState)); svcOver0 = { ...svcOver }; printing0 = JSON.parse(JSON.stringify(printing)); committed = JSON.parse(JSON.stringify(devices)); profiles0 = JSON.parse(JSON.stringify(profiles)); networks0 = JSON.parse(JSON.stringify(networks)); qos0 = { ...qos }; upnp0 = { ...upnp }; discovery0 = structuredClone(discovery); discoveryApps0 = structuredClone(discoveryApps); mdnsOn0 = mdnsOn; drivers0 = JSON.parse(JSON.stringify(drivers)); hardware0 = JSON.parse(JSON.stringify(hardware)); remote0 = JSON.parse(JSON.stringify(remote)); apply = { state: "done" }; return { ok: true };
      case "rollback": if (apply.kind === "release") {
          if (apply.state === "ready") return releaseStep("rolledback", "Upgrade cancelled. Nothing on the router changed.");
          return releaseStep("returning", "Restarting into NixOS 26.05", { state: "rolledback", message: "Went back to NixOS 26.05." });
        }
        if (apply.kind === "update") { apply = { state: "rolledback", kind: "update", message: "Update rolled back" }; return { ok: true }; }
        resetFirewallDraft(); apply = { state: "rolledback", message: "Rolled back" }; return { ok: true };
      case "apply-dismiss": apply = {}; return { ok: true };
      case "counters": {
        const dt = t - lastT; lastT = t;
        for (const i of ifs) { const [rx, tx] = rates(i, t); const lan = i !== "wan" && i !== "trunk0"; ctr[i].rx += (lan ? tx : rx) / 8 * dt; ctr[i].tx += (lan ? rx : tx) / 8 * dt; }
        return { ok: true, t, ifaces: JSON.parse(JSON.stringify(ctr)) };
      }
      case "vnstat": {
        const d = new Date(), mk = (name, scale) => ({ name, total: {}, days: [...Array(14)].map((_, i) => {
          const x = new Date(d); x.setDate(d.getDate() - (13 - i));
          const wk = [0, 6].includes(x.getDay()) ? 1.45 : 1;
          return { date: { year: x.getFullYear(), month: x.getMonth() + 1, day: x.getDate() }, rx: (38 + (i * 37 % 23)) * 1e9 * wk * scale[0], tx: (3.2 + (i * 13 % 5) * 0.6) * 1e9 * scale[1] };
        }), months: [...Array(11)].map((_, i) => ({ date: { year: 2026, month: i + 1 }, rx: (820 + i * 41 + (i * 97 % 120)) * 1e9 * scale[0], tx: (68 + i * 4) * 1e9 * scale[1] })) });
        return { ok: true, interfaces: [mk("wan", [1, 1]), mk("family", [0.04, 9]), mk("iot", [0.02, 4.1]), mk("trusted", [0.08, 2.2])] };
      }
      case "logwatch": {
        const LWC = (() => { const x = new XMLHttpRequest(); x.open("GET", "../logwatch-models.json", false); x.send(); return JSON.parse(x.responseText); })();
        const hw = { memoryMB: 15872, cpus: 4, gpu: true }, budget = (hw.memoryMB - 2048) / 2;
        if (lwDl && lwDl.state === "running") { lwDl.done = Math.min(lwDl.bytes, lwDl.done + lwDl.bytes / 6); if (lwDl.done >= lwDl.bytes) { lwDl.state = "done"; lwFiles[lwDl.file] = lwDl.bytes;
          if (lwDl.kind === "link" && !lwUserModels.some(m => m.file === lwDl.file)) lwUserModels.unshift({ ...lwUserModels[lwUserModels.length - 1], file: lwDl.file, name: lwDl.file.replace(/\.gguf$/, ""),
            verified: !!lwDl.verified, verifiedBy: lwDl.verified ? "source" : null, added: T0, bytes: lwDl.bytes }); } }
        const st = JSON.parse(JSON.stringify({ ...LWC.defaults, ...lwState, guard: { ...LWC.defaults.guard, ...(lwState.guard || {}) },
          warmup: { ...LWC.defaults.warmup, ...(lwState.warmup || {}) }, digest: { ...LWC.defaults.digest, ...(lwState.digest || {}) },
          schedule: { ...LWC.defaults.schedule, ...(lwState.schedule || {}) } }));
        const userModels = lwUserModels.map(m => ({ ...m, fits: m.ramMB <= budget, inUse: st.model === "custom" && st.customPath === `/var/lib/llm/${m.file}` }));
        const preset = LWC.presets[st.model], cur = userModels.find(m => m.inUse);
        return { ok: true, enabled: svcOn("logwatch", svcOver0), settings: st, defaultPrompt: LWC.prompt, site: { backend: "vulkan", model: "/var/lib/llm/model.gguf", remoteUrl: null }, hardware: hw, recommended: "medium",
          presets: Object.entries(LWC.presets).map(([id, v]) => ({ id, ...v, downloaded: lwFiles[v.file] === v.bytes, fits: v.ramMB <= budget })),
          files: { ...lwFiles, ...Object.fromEntries(lwUserModels.map(m => [m.file, m.bytes])) }, download: lwDl, paused: lwPaused, pressure: { cpu: 3.2, memory: 0.4 },
          userModels, hfToken: lwHfToken, timeZone: tzOut(), defaultDigestPrompt: LWC.digestPrompt, llamaCpp: "v1.1.1", thinking: preset ? preset.thinking : cur ? cur.thinking : null,
          units: { "logwatch.timer": lwPaused ? "inactive" : "active", "llama-cpp.service": "inactive", "helios-ai-guard.timer": "active" }, dirty: changes().length > 0 };
      }
      case "logwatch-set": { const d = JSON.parse(rest[0]);
        if (d.model && !["tiny", "small", "medium", "large", "xl", "site", "custom"].includes(d.model)) return { ok: false, error: "model must be a preset, custom or site" };
        if (d.model === "custom" && !d.customPath) return { ok: false, error: "a custom model needs customPath" };
        if (d.interval !== undefined && (d.interval < 5 || d.interval > 240)) return { ok: false, error: "interval must be a whole number from 5 to 240" };
        if (typeof d.prompt === "string") {
          const LWC = (() => { const x = new XMLHttpRequest(); x.open("GET", "../logwatch-models.json", false); x.send(); return JSON.parse(x.responseText); })();
          const n = new TextEncoder().encode(d.prompt.trim()).length;
          if (n < 20 || n > 2000) return { ok: false, error: "prompt must be 20 to 2000 characters" };
          d.prompt = d.prompt.trim() === LWC.prompt.trim() ? null : d.prompt.trim();
        }
        if (d.warmup && d.warmup.count !== undefined && (d.warmup.count < 2 || d.warmup.count > 1000)) return { ok: false, error: "warmup.count must be a whole number from 2 to 1000" };
        if (d.digest && d.digest.time !== undefined && !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(d.digest.time)) return { ok: false, error: "digest.time must be HH:MM (24-hour)" };
        if (d.digest && d.digest.maxTokens !== undefined && (d.digest.maxTokens < 300 || d.digest.maxTokens > 4000)) return { ok: false, error: "digest.maxTokens must be a whole number from 300 to 4000" };
        if (d.schedule && d.schedule.enabled && d.schedule.from === d.schedule.to) return { ok: false, error: "schedule.from and schedule.to must differ" };
        if ((d.schedule && d.schedule.days && !d.schedule.days.length) || (d.digest && d.digest.days && !d.digest.days.length)) return { ok: false, error: "schedule.days must be a list of days: mon tue wed thu fri sat sun (at least one)" };
        lwState = { ...lwState, ...d, guard: { ...(lwState.guard || {}), ...(d.guard || {}) }, warmup: { ...(lwState.warmup || {}), ...(d.warmup || {}) },
          digest: { ...(lwState.digest || {}), ...(d.digest || {}) }, schedule: { ...(lwState.schedule || {}), ...(d.schedule || {}) } }; return { ok: true, dirty: true }; }
      case "logwatch-model-resolve": case "logwatch-model-add": { let d = {}; try { d = JSON.parse(stdin || "{}"); } catch (e) { return { ok: false, error: "Expected JSON on stdin" }; }
        const link = (d.link || "").trim();
        if (!link || /\s/.test(link)) return { ok: false, error: "paste one link (plain ASCII, no spaces)" };
        if (/^(file|ftp):/i.test(link)) return { ok: false, error: "only https links (or http to a LAN mirror)" };
        if (/^http:/i.test(link) && !lwState.lanMirrors) return { ok: false, error: "http is only for a LAN mirror: turn on \"Allow LAN mirrors\" first, or use https" };
        if (/:\/\/[^/]*@/.test(link)) return { ok: false, error: "no user names or passwords in the link: add a Hugging Face token separately" };
        if (/^https?:\/\/(localhost|127\.|10\.|192\.168\.|169\.254\.)/i.test(link) && !lwState.lanMirrors) return { ok: false, error: "that host is a private or local address: downloads only come from the internet" };
        const repoOnly = /^[\w.-]+\/[\w.-]+$/.test(link) || /^https:\/\/(huggingface\.co|hf\.co)\/[\w.-]+\/[\w.-]+\/?$/.test(link);
        const quants = [["Q4_K_M", 1290000000], ["Q5_K_M", 1488355328], ["Q8_0", 2150000000]];
        const repo = repoOnly ? link.replace(/^https:\/\/(huggingface\.co|hf\.co)\//, "").replace(/\/$/, "") : (link.match(/huggingface\.co\/([\w.-]+\/[\w.-]+)\//) || [])[1];
        if (repoOnly && !d.file) return { ok: true, kind: "hf", repo, rev: "main", license: "apache-2.0", gated: false, page: `https://huggingface.co/${repo}`, hfToken: lwHfToken,
          files: quants.map(([q, b]) => ({ path: `${repo.split("/")[1].replace(/-GGUF$/, "")}-${q}.gguf`, file: `${repo.split("/")[1].replace(/-GGUF$/, "")}-${q}.gguf`, bytes: b, sha256: "ab".repeat(32), quant: q })) };
        const file = d.file || link.split("/").pop();
        if (!/\.gguf$/.test(file)) return { ok: false, error: "the link must end in a .gguf file name (letters, digits, . _ -)" };
        if (/-\d{5}-of-\d{5}\.gguf$/.test(file)) return { ok: false, error: "that's one part of a split model: pick a quant that comes as a single .gguf file" };
        const bytes = (quants.find(([q]) => file.includes(q)) || [null, 1700000000])[1], fromHf = !!repo;
        const f = { path: file, file, bytes, sha256: fromHf ? "ab".repeat(32) : null, quant: (file.match(/(I?Q\d\w*|F16|BF16)/) || [])[1] || null,
          ramMB: Math.ceil((bytes * 1.12 / 2 ** 20 + 300) / 128) * 128, fits: true, tooBig: false, diskOk: true, freeMB: 48210, url: link };
        if (cmd === "logwatch-model-resolve") return { ok: true, kind: fromHf ? "hf" : "url", repo: repo || null, rev: "main", license: fromHf ? "apache-2.0" : null, gated: false, page: null, file: f, hfToken: lwHfToken };
        if (lwUserModels.some(m => m.file === file)) return { ok: false, error: `${file} is already there: remove it first to download it again` };
        if (d.sha256 && !/^[0-9a-f]{64}$/.test(d.sha256)) return { ok: false, error: "the sha256 must be 64 hex characters" };
        lwDl = { kind: "link", file, bytes, done: 0, state: "running", verified: fromHf || !!d.sha256 }; return { ok: true, started: file }; }
      case "timezone-set": { const z = rest[0];
        if (z !== "default" && !/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/.test(z)) return { ok: false, error: `'${z}' isn't a time zone name like America/Chicago or Europe/Berlin` };
        tzSaved = z === "default" ? null : z; return { ok: true, timeZone: tzOut(), dirty: true }; }
      case "logwatch-model-use": { const m = lwUserModels.find(x => x.file === rest[0]); if (!m) return { ok: false, error: `no added model ${rest[0]}` };
        lwState = { ...lwState, model: "custom", customPath: `/var/lib/llm/${m.file}`, customRamMB: m.ramMB }; return { ok: true, dirty: true }; }
      case "logwatch-hf-token": { let d = {}; try { d = JSON.parse(stdin || "{}"); } catch (e) { return { ok: false, error: "Expected JSON on stdin" }; }
        if (d.token && !/^hf_[A-Za-z0-9]{20,80}$/.test(d.token)) return { ok: false, error: "That doesn't look like a Hugging Face token (hf_ and letters/digits)" };
        lwHfToken = !!d.token; return { ok: true, hfToken: lwHfToken }; }
      case "logwatch-digests": {
        const day = n => new Date((T0 - n * 86400) * 1000).toISOString().slice(0, 10);
        const items = [{ id: "P1", hash: "4c1f0e9a7b2d3e51", pattern: "systemd-networkd.service: wan: Lost carrier", count: 3, runs: 3, hours: ["03"], state: "new", why: ["new today", "followed by P2 3 times"] },
          { id: "P2", hash: "9a0b1c2d3e4f5061", pattern: "kea-dhcp#-server.service: DHCP#_LEASE_RENEW for wan", count: 7, runs: 4, hours: ["03"], state: "known", why: ["started within 20 min after P1 3 times"] },
          { id: "P3", hash: "77e3a1b2c4d5e6f7", pattern: "sshd.service: Failed password for invalid user admin from #.#.#.# port #", count: 41, runs: 6, hours: ["02", "03"], state: "muted",
            why: ["spike: 41 lines, 5.1x the week's median (8)", "addr-1 also appears in kernel"] }];
        const latest = { day: lwDigestRan ? day(0) : day(1), label: lwDigestRan ? "today so far" : "yesterday", host: "helios", created: T0 - 3600,
          deterministic: { line: "38 warning patterns in 144 checks: 1 new, 1 spike, 0 sent to Flare. firewall: 2 admin-port traps, 14 web knocks; WAN: 3 address leases, link down 3x.",
            verdictGuess: "worth a look", items, aliases: { "addr-1": { units: ["kernel", "sshd.service"], ids: ["P3"] } }, counters: {}, patterns: 38, runs: 144,
            tooling: [{ unit: "helios-backup.service", tool: "config backup", reason: "git push: remote refused the update" }] },
          model: { verdict: "worth a look", findings: [
            { what: "The WAN link dropped three times overnight, each followed by DHCP renewals", evidence: ["P1", "P2"], fact: "systemd-networkd.service: wan: Lost carrier", cause: "A flaky modem or cable between the router and the modem",
              action: "Check the WAN cable and the modem's uptime", confidence: "medium" },
            { what: "One address tried SSH passwords and also hit the firewall trap", evidence: ["P3"], fact: "sshd.service: Failed password for invalid user admin", cause: "An internet scanner", action: "none", confidence: "high" }] },
          meta: { model: "Qwen3-1.7B-Q8_0.gguf", thinking: "switch", mode: "thinking" }, feedback: lwFeedback };
        return { ok: true, settings: { ...LWC0().defaults.digest, ...(lwState.digest || {}) }, latest, running: false, units: { "helios-logwatch-digest.timer": "active" },
          history: [2, 3, 4, 5, 6].map((n, i) => ({ day: day(n), label: null, verdict: ["quiet", "quiet", "worth a look", "quiet", null][i], guess: "quiet",
            findings: [0, 0, 1, 0, 0][i], line: "31 warning patterns in 144 checks: 0 new, 0 spikes, 0 sent to Flare." })) };
      }
      case "logwatch-digest-run": if (lwDigestRan && Date.now() - lwDigestRan < 600000) return { ok: false, error: "the summary ran a moment ago: try again in 10 min" };
        lwDigestRan = Date.now(); return { ok: true, started: true };
      case "logwatch-digest-feedback": { const i = rest[1], m = rest[2]; if (!["0", "1"].includes(i)) return { ok: false, error: "no such finding" };
        if (m === "clear") delete lwFeedback[i]; else lwFeedback[i] = m; return { ok: true, feedback: lwFeedback }; }
      case "logwatch-mutes": {
        const cat = lwMuteCat(), LWC = (() => { const x = new XMLHttpRequest(); x.open("GET", "../logwatch-models.json", false); x.send(); return JSON.parse(x.responseText); })();
        const all = [...lwMutes, ...cat.defaults.filter(d => !lwOff.includes(d.id))];
        const esc = s => s.replace(/[\\^.[$()|*+?{]/g, c => "\\" + c).replace(/[\]}]/g, c => `[${c}]`);
        // JS reads "[]]" (a literal ] in the mute syntax) as an empty class: spell it the JS way
        const re = s => new RegExp(s.replace(/\[\]\]/g, "\\]").replace(/\[\}\]/g, "\\}"));
        const look = p => {
          const i = p.pattern.indexOf(": "), unit = p.pattern.slice(0, i), msg = p.pattern.slice(i + 2);
          const by = all.find(m => (!m.unit || re(`^(${m.unit})$`).test(unit)) && re(m.message).test(msg));
          const severe = p.severity === "severe";
          return { ...p, found: true, firstSeen: p.lastSeen - 600, mutedBy: by ? by.id : null, severe, suggestion: severe ? null : { unit: esc(unit), message: esc(msg) } };
        };
        const i = rest.indexOf("--patterns"), ids = i >= 0 ? rest[i + 1].split("-") : [];
        const hits = id => id === "avahi" ? { last: T0 - 300, lines: 214 } : id === "adguard-client-hangup" ? { last: T0 - 60, lines: 1893 } : null;
        return { ok: true, enabled: svcOn("logwatch", svcOver0), limits: cat.limits, invalid: [],
          warmup: { ...LWC.defaults.warmup, ...(lwState.warmup || {}) },
          defaults: cat.defaults.map(d => ({ ...d, action: d.action || "ignore", default: true, enabled: !lwOff.includes(d.id), hits: hits(d.id) })),
          mutes: lwMutes.map(m => ({ ...m, default: false, enabled: true, hits: null })),
          patterns: ids.map(id => { const p = lwSeen.find(x => x.hash === id); return p ? look(p) : { hash: id, found: false }; }),
          recent: lwSeen.slice().sort((a, b) => b.lastSeen - a.lastSeen).map(look), dirty: changes().length > 0 };
      }
      case "logwatch-mute-add": { const d = JSON.parse(rest[0]);
        if (!d.message || /^\.?\*?$/.test(d.message)) return { ok: false, error: "u: matches every line; make it more specific" };
        try { new RegExp(d.message); if (d.unit) new RegExp(d.unit); } catch (e) { return { ok: false, error: "message doesn't compile" }; }
        if (lwMutes.some(m => (m.unit || null) === (d.unit || null) && m.message === d.message)) return { ok: false, error: "that line is already muted" };
        const m = { id: `m-${(0x1a2b3c4d + ++lwMuteN).toString(16)}`, unit: d.unit || null, message: d.message, action: d.action || "ignore", added: T0, ...(d.reason ? { reason: d.reason } : {}) };
        lwMutes.push(m); return { ok: true, added: m, dirty: false }; }
      case "logwatch-shadow-report": {
        const LWC = (() => { const x = new XMLHttpRequest(); x.open("GET", "../logwatch-models.json", false); x.send(); return JSON.parse(x.responseText); })();
        return { ok: true, enabled: lwState.shadow ?? LWC.defaults.shadow, records: 64, patterns: 41, judged: 37, unknown: 4, agree: 31,
          falseAlarms: 4, misses: 2, disagreements: 6, agreement: 0.838, models: ["Qwen3-1.7B-Q8_0.gguf"], since: T0 - 6 * 86400,
          digest: { "Qwen3-1.7B-Q8_0.gguf": { days: 9, findings: 7, useful: 4 + Object.values(lwFeedback).filter(v => v === "useful").length, wrong: 1 + Object.values(lwFeedback).filter(v => v === "wrong").length,
            led: 1 + Object.values(lwFeedback).filter(v => v === "led").length },
            "Example-2B-Q5_K_M.gguf": { days: 3, findings: 4, useful: 3, wrong: 0, led: 0 } },
          examples: { falseAlarms: [{ pattern: "avahi-daemon.service: Invalid response packet from host #.#.#.#.", verdict: "flare", reason: "network <i>errors</i> on the LAN",
            rules: "quiet", mutedBy: "avahi", byYou: false, ts: T0 - 7200 }],
            misses: [{ pattern: "kea-dhcp#-server.service: Failed to start Kea DHCPv# Server.", verdict: "aurora", reason: "a one-off start failure",
              rules: "flare", mutedBy: null, byYou: false, ts: T0 - 1500 }] } };
      }
      case "logwatch-mute-remove": lwMutes = lwMutes.filter(m => m.id !== rest[0]); return { ok: true, dirty: false };
      case "logwatch-mute-disable": lwOff = [...new Set([...lwOff, rest[0]])]; return { ok: true, dirty: false };
      case "logwatch-mute-enable": lwOff = lwOff.filter(x => x !== rest[0]); return { ok: true, dirty: false };
      case "logwatch-reset": lwState = {}; return { ok: true, dirty: true };
      case "logwatch-model-get": { const x = new XMLHttpRequest(); x.open("GET", "../logwatch-models.json", false); x.send(); const pr = JSON.parse(x.responseText).presets[rest[0]];
        lwDl = { preset: rest[0], file: pr.file, bytes: pr.bytes, done: 0, state: "running" }; return { ok: true, started: rest[0] }; }
      case "logwatch-model-remove": delete lwFiles[rest[0]]; lwUserModels = lwUserModels.filter(m => m.file !== rest[0]); return { ok: true };
      case "logwatch-resume": lwPaused = null; return { ok: true };
      case "dns-health": {
        const rows = [["https://unfiltered.adguard-dns.com/dns-query", null], ["https://cloudflare-dns.com/dns-query", null]];
        if (dnsUpstreamDown) rows[0][1] = "couldn't communicate with upstream: read tcp 10.0.0.2:48212->203.0.113.53:443: read: connection reset by peer";
        const upstreams = rows.map(([upstream, error]) => ({ upstream, ok: !error, error }));
        return { ok: true, checked: true, mode: "parallel", upstreams, failing: upstreams.filter(u => !u.ok).length, total: upstreams.length };
      }
      case "reboot-status": {
        const w = maint.rebootWindow, next = (() => { if (!w.enabled) return null; const [hh, mm] = w.time.split(":").map(Number), d = new Date();
          for (let i = 0; i < 8; i++) { const x = new Date(d); x.setDate(d.getDate() + i); x.setHours(hh, mm, 0, 0); if (w.days.includes(["sun", "mon", "tue", "wed", "thu", "fri", "sat"][x.getDay()]) && x > d) return Math.floor(x / 1000); } return null; })();
        return { ok: true, ...reboot, maintenance: JSON.parse(JSON.stringify(maint)), nextWindow: next };
      }
      case "maintenance-set": { const d = JSON.parse(rest[0]).rebootWindow || {};
        if (d.days && !d.days.length) return { ok: false, error: "days: one or more of mon, tue, wed, thu, fri, sat, sun" };
        if (d.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(d.time)) return { ok: false, error: "time must look like 04:00" };
        maint = { rebootWindow: { ...maint.rebootWindow, ...d } }; return { ok: true, dirty: true }; }
      case "reboot": return { ok: true };
      case "podman": {
        const tiers = { ...dnsPresets, ...dnsTiers };
        const used = new Set(networks0.map(n => n.dnsTier || dnsSite[n.name] || "default"));
        const appliedTiers = { ...Object.fromEntries(Object.entries(dnsPresets).filter(([id]) => used.has(id))), ...dnsTiers0 };
        const backend = !lwState0.backend || lwState0.backend === "site" ? "vulkan" : lwState0.backend;
        const containers = [
          ...Object.entries(appliedTiers).filter(([, tier]) => tier.resolver === "adguard").map(([key, tier]) => ({
            name: key === "default" ? "helios-adguardhome" : `helios-adguardhome-${key}`,
            label: `AdGuard Home · ${tier.label}`, applied: true, unitState: "active", state: "running",
            image: "localhost/helios-adguard:0.107.73", cpu: "0.21%", memory: "38 MB"
          })),
          ...[["printing", "cups", "CUPS"], ["logwatch", "logwatch", "Log watcher"],
            ["notifications", "ntfy", "Notifications (ntfy)"]].map(([service, name, label]) => {
            const applied = svcOn(service, svcOver0);
            const running = applied && service !== "logwatch";
            return { name: `helios-${name}`, label, service, applied,
              configuration: { override: svcOver[service] ?? null, enabled: svcOn(service) },
              unitState: running ? "active" : "inactive", state: running ? "running" : null };
          }),
          ...(svcOn("logwatch", svcOver0) && backend !== "remote" ? [{
            name: "helios-llama", label: `llama.cpp (${backend})`, applied: true, unitState: "inactive"
          }] : [])
        ];
        return { ok: true, available: true, tiers, appliedTiers, resolvers: dnsResolvers, savedTiers: Object.keys(dnsTiers),
          adminGateway: "10.200.0.1", containers, networks: networks.map(n => ({
          name: n.name, label: n.label, override: n.dnsTier, site: dnsSite[n.name] || "default",
          applied: networks0.find(x => x.name === n.name)?.dnsTier || dnsSite[n.name] || "default"
        })) };
      }
      case "podman-logs": return { ok: true, text: `Container ${rest[0]} started successfully.` };
      case "podman-restart": return { ok: true };
      case "podman-tier-set": return saveDemoTier(JSON.parse(rest[0]));
      case "podman-tier-remove": {
        const [id] = rest;
        if (id === "default") return { ok: false, error: "The Default DNS profile cannot be removed" };
        if (networks.some(n => n.dnsTier === id || dnsSite[n.name] === id) || devices.some(d => d.dnsTier === id))
          return { ok: false, error: "Reassign this DNS profile first" };
        delete dnsTiers[id];
        return { ok: true, dirty: true };
      }
      case "podman-dns-set": {
        const network = networks.find(n => n.name === rest[0]);
        if (!network) return { ok: false, error: "unknown network" };
        if (rest[1] === "site") delete network.dnsTier; else network.dnsTier = rest[1];
        return { ok: true, dirty: changes().length > 0 };
      }
      case "services": {
        const active = id => svcOn(id, svcOver0) ? "active" : "inactive";
        return { ok: true, dirty: changes().length > 0,
          core: SCAT.core.map(c => ({ ...c, units: Object.fromEntries(c.units.map(u => [u, "active"])) })),
          services: Object.entries(SCAT.services).map(([id, m]) => ({ id, ...m, default: SVC_DEFAULTS[id], override: svcOver[id] ?? null, enabled: svcOn(id),
            units: Object.fromEntries(m.units.map(u => [u, active(id)])) })), elsewhere: SCAT.elsewhere };
      }
      case "service-set": {
        if (!SCAT.services[rest[0]]) return { ok: false, error: `unknown service '${rest[0]}' (core services can't be switched off)` };
        if (rest[1] === "default") delete svcOver[rest[0]]; else svcOver[rest[0]] = rest[1] === "on";
        return { ok: true, dirty: true };
      }
      case "printing": {
        const used = new Set(printing.printers.map(x => x.deviceUri));
        const drivers = Object.entries(PRN_CAT).map(([id, v]) => ({ id, ...v, enabled: printing.drivers.includes(id) }));
        if (!svcOn("printing", svcOver0)) return { ok: true, enabled: false, running: false, printers: printing.printers.map(x => ({ ...x, live: null, jobs: [] })), jobs: [], failed: [], discovered: [], drivers, siteDrivers: [], networks: [] };
        return { ok: true, enabled: true, running: true, dirty: changes().length > 0,
          printers: printing.printers.map(x => ({ ...x, live: printing0.printers.some(y => y.name === x.name) ? { state: printLive[x.name] || "idle", message: "" } : null, jobs: printJobs.filter(j => j.printer === x.name) })),
          jobs: printJobs, failed: printFailed.filter(j => printing.printers.some(x => x.name === j.printer)), discovered: PRN_FOUND.filter(d => !used.has(d.uri)), siteDrivers: [],
          drivers,
          networks: networks.filter(n => access(n).printing).map(n => n.name) };
      }
      case "printer-models": { const q = (rest[0] || "").toLowerCase();
        return { ok: true, models: [{ model: "everywhere", desc: "Driverless (IPP Everywhere / AirPrint) — best for most printers made since ~2015" },
          ...PRN_MODELS.filter(([m, d]) => !q || d.toLowerCase().includes(q) || m.includes(q)).map(([model, desc]) => ({ model, desc }))] }; }
      case "printer-set": {
        const d = JSON.parse(rest[0]);
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(d.name || "")) return { ok: false, error: "printer name: letters, digits, - and _ (max 64), no spaces" };
        if (!/^(usb|ipp|ipps|dnssd|socket|lpd|http|https|hp|smb):\/\/\S+$/.test(d.deviceUri || "")) return { ok: false, error: "connection must be a printer address like usb://…, ipp://…, dnssd://… or socket://…" };
        if (!d.model) return { ok: false, error: "pick a driver (or “everywhere” for driverless)" };
        const old = d.from ? printing.printers.find(x => x.name === d.from) : null;
        if (printing.printers.some(x => x.name === d.name && x !== old)) return { ok: false, error: `there is already a printer '${d.name}'` };
        const np = { name: d.name, description: d.description || d.name, location: d.location || "", deviceUri: d.deviceUri, model: d.model, ...(d.default ? { default: true } : {}) };
        if (np.default) printing.printers.forEach(x => delete x.default);
        if (old) printing.printers[printing.printers.indexOf(old)] = np; else printing.printers.push(np);
        return { ok: true, printer: np, dirty: true };
      }
      case "printer-remove": printing.printers = printing.printers.filter(x => x.name !== rest[0]); return { ok: true, dirty: true };
      case "printing-drivers": printing.drivers = JSON.parse(rest[0]).sort(); return { ok: true, drivers: printing.drivers, dirty: true };
      case "printer-test": printJobs.push({ id: `${rest[0]}-${40 + printJobs.length}`, printer: rest[0], user: "root", size: 20480, submitted: "just now", status: "", alerts: [] }); return { ok: true, job: printJobs.at(-1).id };
      case "printer-pause": printLive[rest[0]] = rest[1] === "on" ? "paused" : "idle"; return { ok: true };
      case "print-cancel": printJobs = printJobs.filter(j => j.id !== rest[0]); if (!printJobs.some(j => j.printer === "den-inkjet")) printLive["den-inkjet"] = printLive["den-inkjet"] === "paused" ? "paused" : "idle"; return { ok: true };
      case "qos-set": {
        const d = JSON.parse(rest[0]), q = { ...qos, ...d };
        const ch = { algorithm: ["cake", "fq_codel"], link: ["docsis", "ethernet", "vdsl", "adsl", "custom"], fairness: ["device", "triple", "flow"], priority: ["diffserv4", "diffserv3", "besteffort"], rtt: ["internet", "regional", "metro"] };
        for (const [k, v] of Object.entries(ch)) if (!v.includes(q[k])) return { ok: false, error: `${k} must be one of ${v.join(", ")}` };
        for (const k of ["down", "up"]) if (q[k] !== null && !/^\d+(\.\d+)?(kbit|mbit|gbit)$/.test(q[k])) return { ok: false, error: `${k} rate must look like 500mbit or 50mbit` };
        if (q.enabled && (!q.down || !q.up)) return { ok: false, error: "set both rates before turning QoS on (Suggest settings can measure them)" };
        qos = q; return { ok: true, settings: qos, dirty: true };
      }
      case "qos-suggest": {
        const measured = rest.includes("--measure") ? { down: 938.4, up: 38.1, idleMs: 14.2, loadedMs: 96.5 } : null;
        const sug = { link: "docsis", fairness: "device", algorithm: "cake" }, why = {
          link: "A cable modem answered at 192.168.100.1, so this looks like a cable (DOCSIS) line.",
          fairness: "Share the line evenly between home devices first, then between each device's connections.",
          algorithm: "CAKE handles overhead, fairness and priorities in one place." };
        if (measured) { Object.assign(sug, { down: "844mbit", up: "36mbit", ackFilter: true });
          Object.assign(why, { down: "90% of the measured 938.4 Mb/s, so the queue builds here, not at the ISP.", up: "95% of the measured 38.1 Mb/s.",
            ackFilter: "Download is 25× the upload: filtering redundant ACKs frees upload for everything else." }); }
        return new Promise(res => setTimeout(() => res({ ok: true, suggestions: sug, reasons: why, measured, bufferbloatGrade: measured ? "D" : null,
          detected: { cableModem: true, trunkMbps: 2500 } }), measured ? 2500 : 400));
      }
      case "qos": return { ok: true, settings: qos,
        upload: qos.enabled ? { dev: "wan", bandwidth: 6250000, drops: 1203, tins: [tin(390625, 12.3e6, 180, 2101, 3, 0), tin(6250000, 9.01e9, 1350, 8400, 1190, 12), tin(1562500, 98.7e6, 410, 3020, 10, 0)] } : null,
        download: qos.enabled ? { dev: "ifb4wan", bandwidth: 62500000, drops: 5021, tins: [tin(3906250, 81.2e6, 120, 1802, 2, 0), tin(62500000, 479.1e9, 940, 6120, 5011, 44), tin(15625000, 1.29e9, 300, 2440, 8, 0)] } : null };
      case "upnp": {
        const ipName = Object.fromEntries(devices.map(d => [d.ip, d.name]));
        const why = m => { const bd = (upnp.blockedDevices || []).find(n => ipName[m.ip] === n); if (bd) return `device ${bd} is blocked`;
          const bp = (upnp.blockedPorts || []).find(p_ => { const [lo, hi] = p_.split("-").map(Number); return m.ext_port >= lo && m.ext_port <= (hi || lo); }); return bp ? `port ${bp} is blocked` : null; };
        return { ok: true, enabled: upnp.enabled, blockedDevices: upnp.blockedDevices || [], blockedPorts: upnp.blockedPorts || [],
          networks: networks.filter(n => n.role !== "mgmt" && access(n).upnp).map(n => n.name),
          mappings: upnp.enabled ? upnpMaps.map(m => ({ ...m, device: ipName[m.ip] || null, blocked: why(m) })) : [] };
      }
      case "upnp-clear": { const n = upnpMaps.length; upnpMaps = []; return { ok: true, removed: n }; }
      case "upnp-close": { const before = upnpMaps.length; upnpMaps = upnpMaps.filter(m => !(m.proto === rest[0].toUpperCase() && m.ext_port === Number(rest[1])));
        return before === upnpMaps.length ? { ok: false, error: `no open ${rest[0].toUpperCase()} port ${rest[1]}` } : { ok: true, removed: before - upnpMaps.length }; }
      case "upnp-block": case "upnp-unblock": {
        const d = JSON.parse(rest[0]); if (!!d.device === !!d.port) return { ok: false, error: "block either a device or a port" };
        upnp = { blockedDevices: [], blockedPorts: [], ...upnp };
        const key = d.device ? "blockedDevices" : "blockedPorts", val = d.device || String(d.port).trim();
        const rng = d.port ? val.split("-").map(Number) : null;
        if (d.port && (!/^\d{1,5}(-\d{1,5})?$/.test(val) || rng[0] < 1 || (rng[1] ?? rng[0]) > 65535 || (rng[1] ?? rng[0]) < rng[0])) return { ok: false, error: "port must be a number or a range like 6000-6100 (1-65535)" };
        if (cmd === "upnp-unblock") { if (!upnp[key].includes(val)) return { ok: false, error: `${val} isn't blocked` }; upnp[key] = upnp[key].filter(x => x !== val); return { ok: true, dirty: true }; }
        if (!upnp[key].includes(val)) upnp[key] = [...upnp[key], val];
        const ip = d.device && (devices.find(x => x.name === d.device) || {}).ip, [lo, hi] = d.port ? val.split("-").map(Number) : [0, 0];
        const before = upnpMaps.length; upnpMaps = upnpMaps.filter(m => d.device ? m.ip !== ip : !(m.ext_port >= lo && m.ext_port <= (hi || lo)));
        return { ok: true, closed: before - upnpMaps.length, dirty: true };
      }
      case "history": return { ok: true, commits, generations: [43, 42, 41, 40, 39, 38].map((g, i) => ({ gen: g, date: new Date((now0 - i * 86400 * 0.9 - 3000) * 1000).toISOString().slice(0, 16).replace("T", " "), current: i === 0 })),
        backup: { time: now0 - 3600 * 20, changed: true, pushed: true }, outages: outages.slice().reverse() };
      case "notify-info": return { ok: true, enabled: true, exposure: "proxy", url: "https://alerts.example.com",
        topics: { flare: "flare", aurora: "aurora", logwatch: "photon" }, user: phone.user, password: rest.includes("--reveal") ? phone.password : null, configured: true };
      case "notify-credentials": {
        const user = rest[rest.indexOf("--user") + 1] || "", pw = (stdin || "").replace(/[\r\n]+$/, "");
        if (!/^[a-z][a-z0-9_-]{2,31}$/.test(user)) return { ok: false, error: "Username must be 3-32 characters: lowercase letters, digits, - or _, starting with a letter" };
        if (user === "helios") return { ok: false, error: "The username “helios” is reserved for the router" };
        if (pw.length < 12 || pw.length > 128) return { ok: false, error: "Password must be 12 to 128 characters" };
        phone.user = user; phone.password = pw;
        return { ok: true, user, previous: "phone" };
      }
      case "tailscale-login": {
        const key = (stdin || "").trim();
        if (!/^[A-Za-z0-9_-]{16,256}$/.test(key)) return { ok: false, error: "That doesn't look like an auth key. Copy the whole key, e.g. tskey-auth-…" };
        return { ok: true, state: "Running" };
      }
      case "notify-test": return { ok: true };
      case "notify-recent": {
        const opt = name => rest.includes(name) ? rest[rest.indexOf(name) + 1] : null;
        const listed = { flare: "flare", aurora: "aurora", logwatch: "photon" };   // never the sign-in codes
        const want = opt("--topic"), limit = Number(opt("--limit") || 40);
        const seen = Object.fromEntries(rest.filter((x, i) => rest[i - 1] === "--seen").map(x => x.split("=")));
        if (want && !listed[want]) return { ok: false, error: "topic: one of flare, aurora, photon" };
        const kept = kind => notifications[kind].filter(m => m.time >= t - retention.days * 86400).slice(0, retention.maxPerTopic);
        const topics = Object.entries(listed).map(([kind, topic]) => { const list = kept(kind);
          return { kind, topic, total: list.length, error: false, latest: list[0]?.time || 0,
            unread: kind in seen ? list.filter(m => m.time > Number(seen[kind])).length : 0 }; });
        const msgs = (want ? [want] : Object.keys(listed)).flatMap(kind => kept(kind).map(m => ({ kind, ...m }))).sort((a, b) => b.time - a.time);
        let offset = Number(opt("--offset") || 0);
        if (offset >= msgs.length) offset = Math.max(0, Math.floor((msgs.length - 1) / limit) * limit);
        return { ok: true, topics, topic: want, total: msgs.length, offset, limit, retention: { ...retention }, messages: msgs.slice(offset, offset + limit) };
      }
      case "notify-retention-set": {
        const d = JSON.parse(rest[0]), bounds = { days: [1, 90], maxPerTopic: [25, 5000] };
        for (const [k, v] of Object.entries(d))
          if (!bounds[k] || !Number.isInteger(v) || v < bounds[k][0] || v > bounds[k][1])
            return { ok: false, error: `${k} must be a whole number from ${bounds[k]?.[0]} to ${bounds[k]?.[1]}` };
        retention = { ...retention, ...d };
        return { ok: true, retention, dirty: true };
      }
      case "backup": return { ok: true, changed: false, time: t, pushed: true };
      case "account": return { ok: true, user: "admin", sshKeys: 1, passwordChanged: now0 - 86400 * 40, mutableUsers: true, totp: account.totp, totpEnforced: true, totpPending: !!account.pending };
      case "account-password": { let d = {}; try { d = JSON.parse(stdin || "{}"); } catch (e) { return { ok: false, error: "Expected JSON on stdin" }; }
        const pw = d.new || "";
        if (pw.length < 12 || pw.length > 128) return { ok: false, error: "Password must be 12 to 128 characters" };
        if (!d.current) return { ok: false, error: "The current password is wrong" };
        return { ok: true, user: "admin" }; }
      case "account-2fa-begin":
        if (account.totp && !/^(\d{6}|\d{8})$/.test((stdin || "").trim())) return { ok: false, error: "That code doesn't match. Enter the current code from the app, or a recovery code" };
        // Public demo-only base32 seed; the mock checks format, not real OTPs.
        account.pending = "DEMODEMODEMODEMODEMODEMODEMODEMO";
        return { ok: true, user: "admin", secret: account.pending, uri: `otpauth://totp/HeliOS%20%28helios%29:admin?secret=${account.pending}`,
          qrSvg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 21 21"><path d="M0 0h7v7H0zM14 0h7v7h-7zM0 14h7v7H0zM9 9h3v3H9z"/></svg>' };
      case "account-2fa-enable": if (!account.pending) return { ok: false, error: "The setup expired: start again" };
        if (!/^\d{6}$/.test((stdin || "").trim())) return { ok: false, error: "Enter the 6-digit code from the app" };
        account = { totp: true, pending: null }; return { ok: true, user: "admin", recoveryCodes: ["00000001", "00000002", "00000003", "00000004", "00000005"] };
      case "gate": {
        const enabled = svcOn("gate");
        return { ok: true, enabled, url: "https://helios-demo.example.invalid:9090", fqdn: "helios-demo.example.invalid", rescue: true, legacyTotp: account.totp,
          enforced: enabled && gate.enforced, synced: enabled && gate.synced, passkeys: enabled ? gate.passkeys : [], totp: enabled && gate.totp,
          error: null, autheliaVersion: "4.39.28", ca: true,
          certificate: gateName.applied.domain
            ? { domain: gateName.applied.domain, provider: gateName.applied.dnsProvider, tokenSet: gate.tokenSet, issuer: "router", expires: null,
                tokenExpires: gate.tokenExpires, log: gate.tokenSet ? ["info: obtaining certificate", "info: waiting on internal rate limiter"] : undefined }
            : { domain: null, provider: null, tokenSet: false, issuer: "router", expires: null },
          name: { applied: gateName.applied, saved: gateName.saved, site: { domain: null, dnsProvider: null, acmeEmail: null }, readOnly: [] },
          codeNotification: "code" };
      }
      case "gate-domain": {
        const opt = k => { const a = args.find(x => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : null; };
        const current = gateName.applied.domain || gateName.saved.domain;
        const next = args.includes("--clear") ? null : (opt("domain") || "").trim().toLowerCase();
        if (next !== null && !/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?[.])+[a-z]{2,63}$/.test(next))
          return { ok: false, error: "That isn't a name the router can use: lowercase letters, digits and - in parts separated by dots, like helios.example.com" };
        if (current && next !== current && !args.includes("--confirm-rename"))
          return { ok: false, confirm: "rename", from: current, to: next, error: `Passkeys are tied to ${current}. After this change they stop working at the sign-in page and need registering again for ${next || "the router’s own name"} (the code fallback still works). Confirm the rename to go ahead.` };
        gateName.saved = next === null ? { domain: null, dnsProvider: null, acmeEmail: null } : { domain: next, dnsProvider: opt("provider") || "cloudflare", acmeEmail: opt("email") };
        gateName.applied = { ...gateName.saved };   // the demo applies at once
        return { ok: true, changed: true, dirty: true };
      }
      case "gate-sync": { const d = JSON.parse(stdin || "{}"); if (!d.current) return { ok: false, error: "The current password is wrong" };
        gate.synced = true;
        // the demo has no browser key ceremony: pretend one was registered later
        setTimeout(() => { if (!gate.passkeys.length) gate.passkeys = [{ kid: "demo1", description: "pico-fido", created: new Date().toISOString(), lastUsed: null, discoverable: true, verified: true }]; }, 4000);
        return { ok: true, user: "admin" }; }
      case "gate-dns-token": { const d = JSON.parse(stdin || "{}"); if (!d.current) return { ok: false, error: "The current password is wrong" };
        if (!gateName.applied.domain) return { ok: false, error: "No own name for the sign-in page yet: choose “Your own name” above, save and apply first" };
        gate.tokenSet = !!d.token;
        // A demo token containing "short" acts like an 8-day Cloudflare token
        gate.tokenExpires = /short/.test(d.token || "") ? Math.floor(Date.now() / 1000) + 8 * 86400 : null;
        return { ok: true, tokenSet: gate.tokenSet, issuer: "router", tokenExpires: gate.tokenExpires,
          warning: gate.tokenExpires ? "This token expires in 8 days, before the certificate's first renewals. Make a new one with no expiry (Cloudflare: TTL left empty) and set it here." : undefined }; }
      case "gate-code": return { ok: true, code: "7XKQ2M9P", sent: new Date().toISOString().slice(0, 19).replace("T", " "), text: null };
      case "gate-ca": return { ok: true, pem: "-----BEGIN CERTIFICATE-----\nDEMO\n-----END CERTIFICATE-----\n", filename: "helios-demo-ca.crt" };
      case "gate-totp-begin": { const d = JSON.parse(stdin || "{}"); if (!d.current) return { ok: false, error: "The current password is wrong" };
        gate.totp = true;
        return { ok: true, uri: "otpauth://totp/HeliOS:admin?secret=DEMODEMODEMODEMODEMODEMODEMODEMO", secret: "DEMODEMODEMODEMODEMODEMODEMODEMO",
          qrSvg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 21 21"><path d="M0 0h7v7H0zM14 0h7v7h-7zM0 14h7v7H0zM9 9h3v3H9z"/></svg>' }; }
      case "gate-totp-check": return /^\d{6}$/.test((stdin || "").trim()) ? { ok: true } : { ok: false, error: "That code doesn't match. Check the phone's clock is right and try the next code" };
      case "gate-totp-remove": { const d = JSON.parse(stdin || "{}"); if (!d.current) return { ok: false, error: "The current password is wrong" };
        if (gate.enforced && !gate.passkeys.length) return { ok: false, error: "That's the last second factor: add a passkey first, or turn the gate off" };
        gate.totp = false; return { ok: true }; }
      case "gate-passkey-remove": { const d = JSON.parse(stdin || "{}"); if (!d.current) return { ok: false, error: "The current password is wrong" };
        if (gate.enforced && !gate.totp && gate.passkeys.length <= 1) return { ok: false, error: "That's the last second factor: add another passkey or a code first, or turn the gate off" };
        gate.passkeys = gate.passkeys.filter(k => k.kid !== d.kid); return { ok: true }; }
      case "gate-enforce": { const d = JSON.parse(stdin || "{}"); if (!d.current) return { ok: false, error: "The current password is wrong" };
        if (!d.on) { gate.enforced = false; return { ok: true, enforced: false }; }
        if (!gate.synced) return { ok: false, error: "Copy the admin password to the gate first" };
        if (!gate.passkeys.length && !gate.totp) return { ok: false, error: "Register a passkey (recommended) or a code first" };
        const retired = account.totp; account = { totp: false, pending: null }; gate.enforced = true;
        return { ok: true, enforced: true, retiredCockpitCode: retired }; }
      case "account-2fa-disable":
        if (account.totp && !/^(\d{6}|\d{8})$/.test((stdin || "").trim())) return { ok: false, error: "That code doesn't match. Enter the current code from the app, or a recovery code" };
        account = { totp: false, pending: null }; return { ok: true, user: "admin" };
      default: return { ok: false, error: `mock: unknown command ${cmd}` };
    }
  }

  // Like Cockpit's own promise (pkg/lib/cockpit/_internal/deferred.js): handlers run
  // from a timer, and an exception in one is NOT a rejection. It escapes to
  // window.onerror, which is what shows Cockpit's red "Oops" on a real router.
  function cockpitPromise(executor) {
    let state = 0, value, extra, queue = [];
    const settle = (st, v, output) => {
      if (state) return;
      if (st === 1 && v && typeof v.then === "function") { v.then(x => settle(1, x), e => settle(2, e)); return; }
      state = st; value = v; extra = output; setTimeout(drain, 0);
    };
    const drain = () => { const q = queue; queue = []; q.forEach(run); };
    const run = ([next, ok, bad]) => {
      const fn = state === 1 ? ok : bad;
      if (typeof fn === "function") next.resolve(fn(value, extra));   // no try: exceptions escape
      else if (state === 1) next.resolve(value); else next.reject(value, extra);
    };
    const self = {
      then(ok, bad) {
        let resolve, reject;
        const next = cockpitPromise((res, rej) => { resolve = res; reject = rej; });
        queue.push([{ resolve, reject }, ok, bad]);
        if (state) setTimeout(drain, 0);
        return next;
      },
      catch(bad) { return self.then(null, bad); },
      finally(fn) { return self.then(v => { fn(); return v; }, e => { fn(); throw e; }); },
    };
    executor(v => settle(1, v), (e, output) => settle(2, e, output));
    return self;
  }

  // Browser test: the next helios-ctl call (or the next one for `cmd`) fails the way a
  // restarted backend does, e.g. __solMock.failNext("terminated", "counters")
  let failNext = null;
  function spawn(args, opts) {
    let stdin = "";
    const p = cockpitPromise((res, rej) => setTimeout(() => {   // .input() is called synchronously, before this fires
      if (!args[0].endsWith("helios-ctl") && !args[0].endsWith("helios-admin")) return res("");
      if (failNext && (!failNext.cmd || failNext.cmd === args[1])) {
        const problem = failNext.problem; failNext = null;
        return rej({ problem, exit_status: null, exit_signal: null, message: problem });
      }
      Promise.resolve(solctl(args.slice(1), stdin)).then(r => r.ok === false
        ? rej({ exit_status: 1, message: "Unknown error" }, JSON.stringify(r))
        : res(JSON.stringify(r)));
    }, 30));
    p.input = data => { stdin += data; return p; };
    return p;
  }
  window.__solMock.failNext = (problem, cmd = null) => { failNext = { problem, cmd }; };
  window.cockpit = { spawn, location: { path: [], go() {} } };
})();
