"use strict";
(() => {
  // ------------------------------------------------------------------ helpers
  const $ = (sel, root = document) => root.querySelector(sel);
  const MAX_BYTES = 8 * 1024 * 1024;
  const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
  const CERT_TYPES = [...IMAGE_TYPES, "application/pdf"];
  const state = { user: null, tab: "dashboard", eventFilter: "all", certFilter: "all" };

  // Builds DOM nodes with textContent only (never innerHTML), so user-entered text can never run as code.
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
      else if (v === true) el.setAttribute(k, "");
      else el.setAttribute(k, v);
    }
    kids.flat(Infinity).forEach(c => { if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c))); });
    return el;
  }

  async function api(path, { method = "GET", json, form } = {}) {
    const opts = { method, credentials: "same-origin", headers: {} };
    if (json) { opts.headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(json); }
    if (form) opts.body = form;
    let res;
    try { res = await fetch("/api" + path, opts); }
    catch { throw new Error("Cannot reach the server. Check that it is running."); }
    let data = null;
    try { data = await res.json(); } catch { /* not JSON */ }
    if (res.status === 401 && path !== "/login") { showLogin((data && (data.error || data.message)) || "Please log in again."); throw new Error("Please log in again."); }
    if (!res.ok) throw new Error((data && (data.error || data.message)) || `Request failed (${res.status}).`);
    return data;
  }

  function toast(message, type) {
    const t = h("div", { class: "toast" + (type === "error" ? " error" : "") }, message);
    $("#toasts").append(t);
    setTimeout(() => t.remove(), type === "error" ? 7000 : 3500);
  }

  // Runs an action with the button disabled; shows a toast; returns true on success.
  async function act(btn, fn, okMessage) {
    if (btn) btn.disabled = true;
    try { await fn(); if (okMessage) toast(okMessage); return true; }
    catch (err) { toast(err.message, "error"); return false; }
    finally { if (btn) btn.disabled = false; }
  }

  const todayStr = () => { const d = new Date(), p = n => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
  const fmtDate = s => { const d = new Date(String(s) + "T00:00:00"); return Number.isNaN(d.getTime()) ? s : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }); };
  const fmtStamp = s => { const d = new Date(String(s).replace(" ", "T") + "Z"); return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }); };
  const fmtSize = n => n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
  const statusLabel = { pending: "Pending approval", approved: "Approved", rejected: "Rejected" };
  const badge = status => h("span", { class: `badge badge-${status}` }, statusLabel[status] || status);
  const empty = text => h("div", { class: "empty" }, text);
  const field = (label, id, control) => [h("label", { for: id }, label), control];

  function checkFiles(files, allowedTypes) {
    for (const f of files) {
      if (f.size > MAX_BYTES) throw new Error(`"${f.name}" is larger than 8 MB.`);
      if (f.type && !allowedTypes.includes(f.type)) throw new Error(`"${f.name}" is not an allowed file type.`);
    }
  }

  // Dialog asking an admin for an optional note when approving/rejecting. Resolves to the note text, or null if cancelled.
  function askNote(title, confirmLabel) {
    return new Promise(resolve => {
      const dlg = $("#noteDialog");
      $("#noteTitle").textContent = title;
      $("#noteOk").textContent = confirmLabel || "Confirm";
      $("#noteText").value = "";
      dlg.returnValue = "";
      dlg.addEventListener("close", () => resolve(dlg.returnValue === "ok" ? $("#noteText").value.trim() : null), { once: true });
      dlg.showModal();
    });
  }
  function openLightbox(photo) {
    $("#lightboxImg").src = `/api/photos/${photo.id}`;
    $("#lightboxImg").alt = photo.caption || photo.original_name;
    $("#lightboxCaption").textContent = photo.caption || photo.original_name;
    $("#lightbox").showModal();
  }
  async function downloadFile(url, filename) {
    const res = await fetch(url, { credentials: "same-origin" });
    if (!res.ok) { let msg = "Could not download the file."; try { msg = (await res.json()).error || msg; } catch {} throw new Error(msg); }
    const blobUrl = URL.createObjectURL(await res.blob());
    const a = h("a", { href: blobUrl, download: filename });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
  }

  // Approve / Reject button pair used everywhere an admin reviews something.
  function reviewButtons(kind, id, label, after) {
    const mk = (status, text, cls) => h("button", { class: `btn small ${cls}`, type: "button", onclick: async e => {
      const note = await askNote(`${text}: ${label}`, text);
      if (note === null) return;
      if (await act(e.target, () => api(`/${kind}/${id}/review`, { method: "PATCH", json: { status, note } }), `${statusLabel[status]}.`)) after();
    } }, text);
    return [mk("approved", "Approve", "good"), mk("rejected", "Reject", "danger")];
  }

  // ------------------------------------------------------------------ session / shell
  const TABS = {
    student: [["dashboard", "Dashboard"], ["events", "Events"], ["certificates", "My certificates"], ["achievements", "Achievements"]],
    faculty: [["dashboard", "Dashboard"], ["events", "Events"], ["certificates", "Student certificates"], ["achievements", "My achievements"]],
    admin: [["dashboard", "Dashboard"], ["approvals", "Approvals"], ["events", "Events"], ["certificates", "Certificates"], ["achievements", "Achievements"], ["users", "Users"]]
  };

  function showLogin(message) {
    state.user = null;
    $("#appShell").hidden = true;
    $("#loginScreen").hidden = false;
    $("#loginError").textContent = message || "";
    $("#loginPassword").value = "";
  }
  function showApp(user) {
    state.user = user;
    state.tab = "dashboard";
    $("#loginScreen").hidden = true;
    $("#appShell").hidden = false;
    $("#whoEmail").textContent = user.email;
    $("#whoRole").textContent = user.role;
    render();
  }

  async function renderNav() {
    let pending = 0;
    if (state.user.role === "admin") {
      try { const s = await api("/summary"); pending = s.pendingEvents + s.pendingCertificates + s.pendingPhotos + s.pendingAchievements; } catch { /* ignore */ }
    }
    $("#nav").replaceChildren(...TABS[state.user.role].map(([id, label]) =>
      h("button", { type: "button", "aria-current": state.tab === id ? "page" : null, onclick: () => { state.tab = id; render(); } },
        label, id === "approvals" && pending ? h("span", { class: "count" }, pending) : null)));
  }

  const VIEWS = { dashboard: dashboardView, events: eventsView, certificates: certificatesView, achievements: achievementsView, approvals: approvalsView, users: usersView };
  let renderToken = 0;
  async function render() {
    if (!state.user) return;
    const token = ++renderToken, y = window.scrollY, view = $("#view");
    renderNav();
    try {
      const node = await VIEWS[state.tab]();
      if (token !== renderToken) return;
      view.replaceChildren(node);
      window.scrollTo(0, y);
    } catch (err) {
      if (token === renderToken && state.user) view.replaceChildren(h("div", { class: "card" }, h("h2", {}, "Something went wrong"), h("p", {}, err.message), h("button", { class: "btn", onclick: render }, "Try again")));
    }
  }

  // ------------------------------------------------------------------ dashboard
  async function dashboardView() {
    const [s, events] = await Promise.all([api("/summary"), api("/events")]);
    const stat = (value, label, attention) => h("div", { class: "stat" + (attention && value ? " attention" : "") }, h("b", {}, value), h("span", {}, label));
    const cards = s.role === "admin" ? [
      stat(s.pendingEvents, "Events awaiting approval", true), stat(s.pendingCertificates, "Certificates awaiting review", true),
      stat(s.pendingPhotos, "Photographs awaiting approval", true), stat(s.pendingAchievements, "Achievements awaiting review", true),
      stat(s.events, "Approved events"), stat(s.certificates, "Approved certificates"), stat(s.users, "Active users")
    ] : s.role === "faculty" ? [
      stat(s.events, "Approved events"), stat(s.upcomingEvents, "Events not yet completed"),
      stat(s.myPendingEvents, "My events awaiting approval", true), stat(s.myPendingPhotos, "My photographs awaiting approval", true), stat(s.myAchievements, "My achievements")
    ] : [
      stat(s.myCertificates, "Certificates uploaded"), stat(s.approvedCertificates, "Approved"), stat(s.pendingCertificates, "Awaiting review", true), stat(s.myAchievements, "My achievements")
    ];
    const next = events.filter(e => e.status === "approved" && !e.completed && e.date >= todayStr()).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 5);
    const help = { student: "Upload your certificates under “My certificates”. An admin reviews each one, and you can see its status there.",
      faculty: "Propose events, add guest details, and — once an event is completed — upload its photographs. An admin approves events and photographs.",
      admin: "Use “Approvals” to review events, certificates, photographs and achievements, and “Users” to manage who has access." }[s.role];
    return h("div", {}, h("h2", {}, "Dashboard"), h("p", { class: "muted" }, help), h("div", { class: "stats" }, cards),
      h("div", { class: "card" }, h("h3", {}, "Upcoming events"),
        next.length ? h("ul", { class: "guest-list" }, next.map(e => h("li", {}, h("span", {}, h("b", {}, e.title), e.location ? ` — ${e.location}` : ""), h("span", { class: "muted" }, fmtDate(e.date))))) : empty("No upcoming events.")));
  }

  // ------------------------------------------------------------------ events
  async function eventsView() {
    const events = await api("/events");
    const staff = state.user.role !== "student";
    const list = h("div");
    const filters = [["all", "All events"], ["upcoming", "Upcoming"], ["completed", "Completed"], ...(staff ? [["pending", "Awaiting approval"], ["rejected", "Rejected"]] : [])];
    const apply = () => {
      const f = state.eventFilter;
      const shown = events.filter(e => f === "all" || (f === "upcoming" && e.status === "approved" && !e.completed) || (f === "completed" && e.completed) || f === e.status);
      list.replaceChildren(...(shown.length ? shown.map(eventCard) : [empty("No events to show here.")]));
    };
    const select = h("select", { id: "eventFilter", onchange: e => { state.eventFilter = e.target.value; apply(); } },
      filters.map(([v, t]) => h("option", { value: v, selected: v === state.eventFilter }, t)));
    apply();
    return h("div", {}, h("h2", {}, "Events"), staff ? newEventForm() : null,
      h("div", { class: "row" }, h("label", { for: "eventFilter", style: "margin:0" }, "Show:"), h("div", { style: "max-width:220px" }, select)), h("div", { style: "height:.75rem" }), list);
  }

  function newEventForm() {
    const admin = state.user.role === "admin";
    const form = h("form", {
      onsubmit: async e => {
        e.preventDefault();
        const f = e.target, btn = $("button[type=submit]", f);
        if (await act(btn, () => api("/events", { method: "POST", json: Object.fromEntries(new FormData(f)) }), admin ? "Event created." : "Event submitted for admin approval.")) render();
      }
    },
      h("div", { class: "grid-2" }, field("Event title", "evTitle", h("input", { id: "evTitle", name: "title", required: true, maxlength: 150 })),
        field("Date", "evDate", h("input", { id: "evDate", name: "date", type: "date", required: true }))),
      field("Location", "evLoc", h("input", { id: "evLoc", name: "location", maxlength: 150 })),
      field("Description", "evDesc", h("textarea", { id: "evDesc", name: "description", rows: 3, maxlength: 2000 })),
      h("div", { style: "margin-top:.75rem" }, h("button", { class: "btn primary", type: "submit" }, admin ? "Create event" : "Submit event for approval")));
    return h("details", { class: "form-box" }, h("summary", {}, "Add a new event"), admin ? null : h("p", { class: "muted small-text" }, "New events are reviewed by an admin before students can see them."), form);
  }

  function eventCard(e) {
    const staff = state.user.role !== "student", admin = state.user.role === "admin";
    const card = h("article", { class: "card" });
    card.append(h("div", { class: "event-head" },
      h("div", {}, h("h3", {}, e.title), h("div", { class: "event-meta" }, fmtDate(e.date), e.location ? ` · ${e.location}` : "", staff && e.created_by ? ` · added by ${e.created_by}` : "")),
      h("div", { class: "row" }, staff && e.status !== "approved" ? badge(e.status) : null, e.completed ? h("span", { class: "badge badge-info" }, "Completed") : (e.status === "approved" ? h("span", { class: "badge badge-info" }, "Upcoming") : null))));
    if (e.description) card.append(h("p", {}, e.description));
    if (staff && e.status === "rejected" && e.review_note) card.append(h("div", { class: "note" }, `Admin note: ${e.review_note}`));
    if (staff && e.status === "pending") card.append(h("div", { class: "note" }, "Waiting for admin approval. Students cannot see this event yet."));

    const actions = h("div", { class: "row", style: "margin:.5rem 0" });
    if (admin && e.status === "pending") actions.append(...reviewButtons("events", e.id, e.title, render));
    if (e.canComplete) actions.append(h("button", { class: "btn small", type: "button", onclick: async ev => {
      if (!confirm("Mark this event as completed? You can then upload its photographs.")) return;
      if (await act(ev.target, () => api(`/events/${e.id}/complete`, { method: "PATCH" }), "Event marked completed.")) render();
    } }, "Mark event completed"));
    if (e.canDelete) actions.append(h("button", { class: "btn small danger", type: "button", onclick: async ev => {
      if (!confirm(`Delete “${e.title}”, its guests and its photographs? This cannot be undone.`)) return;
      if (await act(ev.target, () => api(`/events/${e.id}`, { method: "DELETE" }), "Event deleted.")) render();
    } }, "Delete event"));
    if (actions.children.length) card.append(actions);

    // Guests
    card.append(h("h4", {}, "Guests"));
    card.append(e.guests.length ? h("ul", { class: "guest-list" }, e.guests.map(g => h("li", {},
      h("div", {}, h("b", {}, g.name), [g.designation, g.organization].filter(Boolean).length ? ` — ${[g.designation, g.organization].filter(Boolean).join(", ")}` : "", g.bio ? h("div", { class: "muted small-text" }, g.bio) : null),
      g.canDelete ? h("button", { class: "btn small danger", type: "button", "aria-label": `Remove guest ${g.name}`, onclick: async ev => {
        if (!confirm(`Remove guest “${g.name}”?`)) return;
        if (await act(ev.target, () => api(`/guests/${g.id}`, { method: "DELETE" }), "Guest removed.")) render();
      } }, "Remove") : null))) : h("p", { class: "muted small-text" }, "No guest details have been added yet."));
    if (e.canAddGuests) card.append(guestForm(e));

    // Photographs
    card.append(h("h4", {}, "Event photographs"));
    card.append(e.photos.length ? h("div", { class: "gallery" }, e.photos.map(p => photoTile(p, admin))) : h("p", { class: "muted small-text" }, "No photographs yet."));
    if (e.canAddPhotos) card.append(photoForm(e, admin));
    else if (staff && e.status === "approved" && !e.completed)
      card.append(h("p", { class: "note" }, e.canComplete ? "Photographs can be uploaded after you mark this event as completed." : "Photographs can be uploaded after the event date, once the event is marked completed."));
    return card;
  }

  function guestForm(e) {
    const form = h("form", { onsubmit: async ev => {
      ev.preventDefault();
      const f = ev.target;
      if (await act($("button[type=submit]", f), () => api(`/events/${e.id}/guests`, { method: "POST", json: Object.fromEntries(new FormData(f)) }), "Guest added.")) render();
    } },
      h("div", { class: "grid-2" }, field("Guest name", `gn${e.id}`, h("input", { id: `gn${e.id}`, name: "name", required: true, maxlength: 150 })),
        field("Designation", `gd${e.id}`, h("input", { id: `gd${e.id}`, name: "designation", maxlength: 150 }))),
      field("Organization", `go${e.id}`, h("input", { id: `go${e.id}`, name: "organization", maxlength: 150 })),
      field("Short bio", `gb${e.id}`, h("textarea", { id: `gb${e.id}`, name: "bio", rows: 2, maxlength: 1000 })),
      h("div", { style: "margin-top:.75rem" }, h("button", { class: "btn primary small", type: "submit" }, "Add guest")));
    return h("details", { class: "form-box" }, h("summary", {}, "Add guest details"), form);
  }

  function photoForm(e, admin) {
    const input = h("input", { id: `ph${e.id}`, name: "photos", type: "file", accept: IMAGE_TYPES.join(","), multiple: true, required: true });
    const form = h("form", { onsubmit: async ev => {
      ev.preventDefault();
      const f = ev.target, btn = $("button[type=submit]", f);
      if (await act(btn, async () => {
        checkFiles([...input.files], IMAGE_TYPES);
        if (input.files.length > 8) throw new Error("Choose at most 8 photographs at a time.");
        await api(`/events/${e.id}/photos`, { method: "POST", form: new FormData(f) });
      }, admin ? "Photographs uploaded." : "Photographs uploaded and sent for admin approval.")) render();
    } },
      field("Choose photographs (JPG, PNG or WEBP — up to 8 at a time, 8 MB each)", `ph${e.id}`, input),
      field("Caption (optional)", `pc${e.id}`, h("input", { id: `pc${e.id}`, name: "caption", maxlength: 200 })),
      h("div", { style: "margin-top:.75rem" }, h("button", { class: "btn primary small", type: "submit" }, "Upload photographs")));
    return h("details", { class: "form-box", open: true }, h("summary", {}, "Upload event photographs"), admin ? null : h("p", { class: "muted small-text" }, "Photographs become visible to students after an admin approves them."), form);
  }

  function photoTile(p, admin) {
    return h("figure", { class: "photo", style: "margin:0" },
      h("button", { class: "thumb", type: "button", "aria-label": `View photograph ${p.caption || p.original_name}`, onclick: () => openLightbox(p) },
        h("img", { src: `/api/photos/${p.id}`, alt: p.caption || p.original_name, loading: "lazy" })),
      h("p", {}, p.caption || p.original_name),
      h("div", { class: "row" }, p.status !== "approved" ? badge(p.status) : null,
        admin && p.status === "pending" ? reviewButtons("photos", p.id, p.caption || p.original_name, render) : null,
        p.canDelete ? h("button", { class: "btn small danger", type: "button", onclick: async ev => {
          if (!confirm("Delete this photograph?")) return;
          if (await act(ev.target, () => api(`/photos/${p.id}`, { method: "DELETE" }), "Photograph deleted.")) render();
        } }, "Delete") : null));
  }

  // ------------------------------------------------------------------ certificates
  async function certificatesView() {
    const certs = await api("/certificates");
    const role = state.user.role, student = role === "student", admin = role === "admin";
    const root = h("div", {}, h("h2", {}, student ? "My certificates" : admin ? "Student certificates" : "Approved student certificates"));
    if (student) root.append(certificateForm());
    if (!student) root.append(h("p", { class: "muted" }, admin ? "Review each certificate, then approve or reject it." : "You can see certificates that an admin has approved."));

    const list = h("div");
    const apply = () => {
      const shown = certs.filter(c => state.certFilter === "all" || c.status === state.certFilter);
      list.replaceChildren(shown.length ? certTable(shown, student, admin) : empty("No certificates to show here."));
    };
    if (student || admin) {
      const select = h("select", { id: "certFilter", onchange: e => { state.certFilter = e.target.value; apply(); } },
        [["all", "All"], ["pending", "Pending approval"], ["approved", "Approved"], ["rejected", "Rejected"]].map(([v, t]) => h("option", { value: v, selected: v === state.certFilter }, t)));
      root.append(h("div", { class: "row" }, h("label", { for: "certFilter", style: "margin:0" }, "Show:"), h("div", { style: "max-width:220px" }, select)), h("div", { style: "height:.75rem" }));
    } else state.certFilter = "all";
    apply();
    root.append(list);
    return root;
  }

  function certificateForm() {
    const input = h("input", { id: "certFile", name: "certificate", type: "file", accept: CERT_TYPES.join(","), required: true });
    const form = h("form", { onsubmit: async ev => {
      ev.preventDefault();
      const f = ev.target;
      if (await act($("button[type=submit]", f), async () => {
        checkFiles([...input.files], CERT_TYPES);
        await api("/certificates", { method: "POST", form: new FormData(f) });
      }, "Certificate uploaded. An admin will review it.")) render();
    } },
      h("div", { class: "grid-2" }, field("Certificate title", "certTitle", h("input", { id: "certTitle", name: "title", required: true, maxlength: 150, placeholder: "e.g. Python for Everybody" })),
        field("Issued by (optional)", "certIssuer", h("input", { id: "certIssuer", name: "issuer", maxlength: 150, placeholder: "e.g. Coursera" }))),
      field("Certificate file (PDF, JPG, PNG or WEBP — max 8 MB)", "certFile", input),
      h("div", { style: "margin-top:.75rem" }, h("button", { class: "btn primary", type: "submit" }, "Upload certificate")));
    return h("div", { class: "card" }, h("h3", {}, "Upload a certificate"), form);
  }

  function certRow(c, student, admin) {
    const label = c.title || c.original_name;
    const [approveBtn, rejectBtn] = admin ? reviewButtons("certificates", c.id, label, render) : [null, null];
    const downloadBtn = h("button", { class: "btn small", type: "button",
      onclick: ev => act(ev.target, () => downloadFile(`/api/certificates/${c.id}/download`, c.original_name)) }, "Download");
    const deleteBtn = c.canDelete ? h("button", { class: "btn small danger", type: "button", onclick: async ev => {
      if (!confirm("Delete this certificate?")) return;
      if (await act(ev.target, () => api(`/certificates/${c.id}`, { method: "DELETE" }), "Certificate deleted.")) render();
    } }, "Delete") : null;
    return h("tr", {},
      h("td", {}, h("b", {}, label),
        c.issuer ? h("span", { class: "small-text muted" }, `Issued by ${c.issuer}`) : null,
        h("span", { class: "small-text muted" }, `${c.original_name} · ${fmtSize(c.size)}`)),
      student ? null : h("td", {}, c.owner),
      h("td", {}, fmtStamp(c.uploaded_at)),
      h("td", {}, badge(c.status), c.review_note ? h("span", { class: "small-text muted" }, `Note: ${c.review_note}`) : null),
      h("td", {}, h("div", { class: "row" },
        downloadBtn,
        admin && c.status !== "approved" ? approveBtn : null,
        admin && c.status !== "rejected" ? rejectBtn : null,
        deleteBtn)));
  }

  function certTable(rows, student, admin) {
    const head = h("tr", {}, h("th", {}, "Certificate"), student ? null : h("th", {}, "Student"), h("th", {}, "Uploaded"), h("th", {}, "Status"), h("th", {}, "Actions"));
    return h("div", { class: "table-wrap" }, h("table", {}, h("thead", {}, head), h("tbody", {}, rows.map(c => certRow(c, student, admin)))));
  }

  // ------------------------------------------------------------------ achievements
  async function achievementsView() {
    const rows = await api("/achievements");
    const admin = state.user.role === "admin";
    const form = h("form", { onsubmit: async ev => {
      ev.preventDefault();
      const f = ev.target;
      if (await act($("button[type=submit]", f), () => api("/achievements", { method: "POST", json: Object.fromEntries(new FormData(f)) }),
        admin ? "Achievement added." : "Achievement submitted for admin approval.")) render();
    } },
      field("Achievement title", "achTitle", h("input", { id: "achTitle", name: "title", required: true, maxlength: 150 })),
      field("Details", "achDesc", h("textarea", { id: "achDesc", name: "description", rows: 3, maxlength: 1000 })),
      h("div", { style: "margin-top:.75rem" }, h("button", { class: "btn primary", type: "submit" }, admin ? "Add achievement" : "Submit for approval")));
    return h("div", {}, h("h2", {}, admin ? "Achievements" : "My achievements"),
      h("div", { class: "card" }, h("h3", {}, "Submit an achievement"), form),
      rows.length ? h("div", { class: "table-wrap" }, h("table", {},
        h("thead", {}, h("tr", {}, h("th", {}, "Achievement"), admin ? h("th", {}, "By") : null, h("th", {}, "Status"), h("th", {}, "Actions"))),
        h("tbody", {}, rows.map(a => h("tr", {},
          h("td", {}, h("b", {}, a.title), a.description ? h("span", { class: "small-text muted" }, a.description) : null),
          admin ? h("td", {}, a.owner, h("span", { class: "small-text muted" }, a.owner_role)) : null,
          h("td", {}, badge(a.status), a.review_note ? h("span", { class: "small-text muted" }, `Note: ${a.review_note}`) : null),
          h("td", {}, h("div", { class: "row" },
            admin && a.status === "pending" ? reviewButtons("achievements", a.id, a.title, render) : null,
            a.canDelete ? h("button", { class: "btn small danger", type: "button", onclick: async ev => {
              if (!confirm("Delete this achievement?")) return;
              if (await act(ev.target, () => api(`/achievements/${a.id}`, { method: "DELETE" }), "Achievement deleted.")) render();
            } }, "Delete") : null))))))) : empty("No achievements yet."));
  }

  // ------------------------------------------------------------------ admin: approvals
  async function approvalsView() {
    const [events, certs, photos, achievements] = await Promise.all([api("/events"), api("/certificates"), api("/photos/pending"), api("/achievements")]);
    const pe = events.filter(e => e.status === "pending"), pc = certs.filter(c => c.status === "pending"), pa = achievements.filter(a => a.status === "pending");
    const section = (title, items, build) => h("div", { class: "card" }, h("h3", {}, `${title} (${items.length})`), items.length ? items.map(build) : empty("Nothing waiting."));
    const item = (title, sub, buttons) => h("div", { class: "row", style: "justify-content:space-between;border-bottom:1px solid var(--line);padding:.6rem 0" },
      h("div", {}, h("b", {}, title), h("div", { class: "muted small-text" }, sub)), h("div", { class: "row" }, buttons));
    return h("div", {}, h("h2", {}, "Approvals"), h("p", { class: "muted" }, "Everything below is waiting for an admin decision."),
      section("Events proposed by faculty", pe, e => item(e.title, `${fmtDate(e.date)}${e.location ? " · " + e.location : ""} · by ${e.created_by}`, reviewButtons("events", e.id, e.title, render))),
      section("Student certificates", pc, c => item(c.title || c.original_name, `${c.owner} · ${c.original_name}`, [
        h("button", { class: "btn small", type: "button", onclick: ev => act(ev.target, () => downloadFile(`/api/certificates/${c.id}/download`, c.original_name)) }, "View file"),
        ...reviewButtons("certificates", c.id, c.title || c.original_name, render)])),
      section("Event photographs", photos, p => h("div", { class: "row", style: "justify-content:space-between;border-bottom:1px solid var(--line);padding:.6rem 0" },
        h("div", { class: "row" }, h("button", { class: "thumb", type: "button", style: "border:0;background:none;padding:0;cursor:zoom-in", onclick: () => openLightbox(p) },
          h("img", { src: `/api/photos/${p.id}`, alt: p.caption || p.original_name, style: "width:90px;height:64px;object-fit:cover;border-radius:6px" })),
          h("div", {}, h("b", {}, p.event_title), h("div", { class: "muted small-text" }, `${p.caption || p.original_name} · by ${p.uploaded_by}`))),
        h("div", { class: "row" }, reviewButtons("photos", p.id, p.caption || p.original_name, render)))),
      section("Achievements", pa, a => item(a.title, `${a.owner} (${a.owner_role})${a.description ? " · " + a.description : ""}`, reviewButtons("achievements", a.id, a.title, render))));
  }

  // ------------------------------------------------------------------ admin: users
  async function usersView() {
    const users = await api("/admin/users");
    const addForm = h("form", { onsubmit: async ev => {
      ev.preventDefault();
      const f = ev.target;
      if (await act($("button[type=submit]", f), () => api("/admin/users", { method: "POST", json: Object.fromEntries(new FormData(f)) }), "Account created.")) render();
    } },
      h("div", { class: "grid-2" }, field("University email", "uEmail", h("input", { id: "uEmail", name: "email", type: "email", required: true, maxlength: 150 })),
        field("Role", "uRole", h("select", { id: "uRole", name: "role" }, ["student", "faculty", "admin"].map(r => h("option", { value: r }, r))))),
      field("Temporary password (min. 8 characters)", "uPass", h("input", { id: "uPass", name: "password", type: "password", minlength: 8, maxlength: 72, required: true, autocomplete: "new-password" })),
      h("div", { style: "margin-top:.75rem" }, h("button", { class: "btn primary", type: "submit" }, "Create account")));
    const update = async (u, changes, ok) => {
      await act(null, () => api(`/admin/users/${encodeURIComponent(u.email)}`, { method: "PATCH", json: changes }), ok);
      render(); // always refresh, so a rejected change snaps back to the saved value
    };
    return h("div", {}, h("h2", {}, "Users and permissions"),
      h("p", { class: "muted" }, "Choose each person's role, or switch their access off. Changes apply on their next request."),
      h("details", { class: "form-box" }, h("summary", {}, "Add a user"), addForm),
      h("div", { class: "table-wrap" }, h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Email"), h("th", {}, "Role"), h("th", {}, "Access"))),
        h("tbody", {}, users.map(u => {
          const me = u.email.toLowerCase() === state.user.email.toLowerCase();
          return h("tr", {}, h("td", {}, u.email, me ? h("span", { class: "small-text muted" }, "This is you") : null),
            h("td", {}, h("select", { "aria-label": `Role for ${u.email}`, disabled: me, onchange: e => update(u, { role: e.target.value }, "Role updated.") },
              ["student", "faculty", "admin"].map(r => h("option", { value: r, selected: r === u.role }, r)))),
            h("td", {}, h("label", { style: "margin:0;font-weight:400" }, h("input", { type: "checkbox", checked: u.active, disabled: me, onchange: e => update(u, { active: e.target.checked }, e.target.checked ? "Access enabled." : "Access disabled.") }), " Allowed to sign in")));
        })))));
  }

  // ------------------------------------------------------------------ start-up
  $("#loginForm").addEventListener("submit", async e => {
    e.preventDefault();
    const btn = $("button[type=submit]", e.target);
    btn.disabled = true; $("#loginError").textContent = "";
    try { const data = await api("/login", { method: "POST", json: { email: $("#loginEmail").value, password: $("#loginPassword").value } }); showApp(data.user); }
    catch (err) { $("#loginError").textContent = err.message; }
    finally { btn.disabled = false; }
  });
  $("#logoutBtn").addEventListener("click", async () => { try { await api("/logout", { method: "POST" }); } catch { /* ignore */ } showLogin(""); });
  $("#lightbox").addEventListener("click", e => { if (e.target.id === "lightbox") e.target.close(); });
  $("#lightbox").addEventListener("close", () => { $("#lightboxImg").removeAttribute("src"); });

  api("/me").then(d => showApp(d.user)).catch(() => showLogin(""));
})();
