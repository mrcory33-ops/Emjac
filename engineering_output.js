/* engineering_output.js — Engineering Output (Excel + Engineer Queues + Work/Checking timers) v7
   - Excel import (no PDF)
   - No IndexedDB
   - No persistence (refresh clears)
   - Per engineer: max 1 WORK + max 1 CHECKING concurrently
   - Jobs assigned to queue are removed from Unassigned select
   - Engineer queues are collapsible
   - Opens as its own page (router-aware + strong fallback that hides other pages)
   - Exposes: window.openEngineeringOutput()
*/
(function(){
  "use strict";

  const PAGE_ID = "pageEngineeringOutput";
  const TAB_KEY = "engineeringOutput"; // matches <section data-page="engineeringOutput">
  const ENGINEERS = ["David","Anthony","Chuck","Carlos","Maurice","Nickolas"];

  const $ = (sel, root=document) => root.querySelector(sel);

  const fmt = (ms) => {
    ms = Math.max(0, Number(ms)||0);
    const s = Math.floor(ms/1000);
    const hh = String(Math.floor(s/3600)).padStart(2,"0");
    const mm = String(Math.floor((s%3600)/60)).padStart(2,"0");
    const ss = String(s%60).padStart(2,"0");
    return `${hh}:${mm}:${ss}`;
  };

  function forceHideAllOtherPages(){
    document.querySelectorAll('section[id^="page"]').forEach(sec=>{
      if(sec.id === PAGE_ID) return;
      sec.hidden = true;
      sec.style.display = "none";
      sec.classList && sec.classList.remove("active","shown");
    });
  }

  function showPage() {
    const sec = document.getElementById(PAGE_ID);
    if(!sec){ console.error("[EO] Missing #"+PAGE_ID); return; }

    // Prefer app router if it exists
    if (window.UI && typeof window.UI.setActiveTab === "function") {
      try { window.UI.setActiveTab(TAB_KEY); } catch(e) { /* ignore */ }
    } else {
      // Strong fallback: make sure we don't overlay on top of other pages
      forceHideAllOtherPages();
    }

    sec.hidden = false;
    sec.style.display = "block";
    sec.classList && sec.classList.add("active");
    requestAnimationFrame(() => sec.classList && sec.classList.add("shown"));
  }
  window.openEngineeringOutput = showPage;

  function hidePage(){
    const sec = document.getElementById(PAGE_ID);
    if(!sec) return;
    sec.classList && sec.classList.remove("shown");
    sec.classList && sec.classList.remove("active");
    sec.style.display = "none";
    sec.hidden = true;
  }

  // Hide EO when user navigates to ANY other tab (non-invasive)
  function bindHideOnOtherNav(){
    const nav = document.getElementById("sideNav");
    if(!nav || nav.dataset.eoHideBound==="1") return;
    nav.dataset.eoHideBound = "1";
    nav.addEventListener("click", (e)=>{
      const btn = e.target && e.target.closest ? e.target.closest("button") : null;
      if(!btn) return;
      if(btn.id === "navEngineeringOutput") return;
      if(btn.id && btn.id.startsWith("nav")) hidePage();
    }, true);
  }
  bindHideOnOtherNav();

  // ---------------- State (in-memory) ----------------
  const state = {
    unassigned: [],
    queues: {},
    jobsById: {},
    completed: [],
    collapsed: {},
    timer: { intervalId:null, lastTs:0 },
    nextId: 1,
  };

  ENGINEERS.forEach(e => { state.queues[e] = []; state.collapsed[e] = false; });

  // ---------------- Persistence (localStorage) ----------------
  const LS_EO = "emjac_engineering_output_state_v1";
  const LS_ADMIN = "emjac_is_admin_v1"; // shared with main app (sessionStorage)

  const isAdmin = () => {
    try { return sessionStorage.getItem(LS_ADMIN) === "1"; } catch(e) { return false; }
  };

  function requireAdmin(actionLabel){
    if(isAdmin()) return true;
    // Open existing admin PIN modal (from app_v73.js) if available
    try{
      const btn = document.getElementById("adminToggle");
      if(btn) btn.click();
    }catch(e){}
    setStatusChip(`${actionLabel} requires Admin PIN (unlock then try again).`, "bad");
    return false;
  }

  function safeFileName(parts, fallback){
    const s = (parts||[]).filter(Boolean).join("_").replace(/[^a-zA-Z0-9 _-]/g, "").trim();
    return s || fallback || "EngineeringOutput_Session";
  }

  function resetState(){
    state.unassigned = [];
    state.jobsById = {};
    state.completed = [];
    state.nextId = 1;
    ENGINEERS.forEach(e => { state.queues[e] = []; state.collapsed[e] = false; });
    stopTicker();
  }

  function snapshotForSave(){
    // Do not persist runtime-only timer interval ids
    return {
      v: 1,
      savedAt: new Date().toISOString(),
      nextId: state.nextId,
      unassigned: state.unassigned,
      queues: state.queues,
      jobsById: state.jobsById,
      completed: state.completed,
      collapsed: state.collapsed
    };
  }

  function applySnapshot(raw){
    if(!raw) return false;
    const s = raw;
    // minimal validation
    if(!s || typeof s !== "object") return false;

    resetState();

    state.nextId = Number(s.nextId) || 1;
    state.unassigned = Array.isArray(s.unassigned) ? s.unassigned : [];
    state.completed = Array.isArray(s.completed) ? s.completed : [];

    state.queues = state.queues || {};
    state.collapsed = state.collapsed || {};
    ENGINEERS.forEach(e=>{
      const q = (s.queues && s.queues[e]) || [];
      state.queues[e] = Array.isArray(q) ? q : [];
      state.collapsed[e] = !!(s.collapsed && s.collapsed[e]);
    });

    state.jobsById = (s.jobsById && typeof s.jobsById === "object") ? s.jobsById : {};

    // Ensure jobs referenced by queues exist, filter bad ids
    ENGINEERS.forEach(e=>{
      state.queues[e] = (state.queues[e]||[]).filter(id => state.jobsById[id]);
    });

    return true;
  }

  let __saveT = null;
  function scheduleSave(){
    // debounce
    if(__saveT) clearTimeout(__saveT);
    __saveT = setTimeout(()=>{
      __saveT = null;
      try{ localStorage.setItem(LS_EO, JSON.stringify(snapshotForSave())); }catch(e){}
    }, 250);
  }

  function loadPersisted(){
    try{
      const raw = localStorage.getItem(LS_EO);
      if(!raw) return false;
      const parsed = JSON.parse(raw);
      const ok = applySnapshot(parsed);
      if(ok){
        setStatusChip("Restored previous Engineering Output session", "good");
      }
      return ok;
    }catch(e){
      return false;
    }
  }

  async function importSessionFromFile(file){
    if(!file) return;
    try{
      const txt = await file.text();
      const parsed = JSON.parse(txt);
      const ok = applySnapshot(parsed);
      if(!ok){
        setStatusChip("Invalid session file.", "bad");
        return;
      }
      setStatusChip("Session imported.", "good");
      renderAll();
      scheduleSave();
    }catch(e){
      setStatusChip("Failed to import session (bad JSON).", "bad");
    }
  }

  function exportSession(){
    if(!requireAdmin("Export Session")) return;
    try{
      const data = JSON.stringify(snapshotForSave(), null, 2);
      const blob = new Blob([data], { type:"application/json" });
      const a = document.createElement("a");
      const now = new Date();
      const stamp = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,"0")}-${String(now.getDate()).padStart(2,"0")}`;
      a.href = URL.createObjectURL(blob);
      a.download = safeFileName(["EngineeringOutput", "Session", stamp], "EngineeringOutput_Session") + ".json";
      document.body.appendChild(a);
      a.click();
      setTimeout(()=>{ try{ URL.revokeObjectURL(a.href); a.remove(); }catch(e){} }, 500);
      setStatusChip("Session exported.", "good");
    }catch(e){
      setStatusChip("Export failed.", "bad");
    }
  }

  function clearSession(){
    if(!requireAdmin("Clear Session")) return;
    const ok = window.confirm("Clear Engineering Output session data on this device?");
    if(!ok) return;
    try{ localStorage.removeItem(LS_EO); }catch(e){}
    resetState();
    setStatusChip("Session cleared.", "warn");
    renderAll();
    scheduleSave();
  }


  function esc(s){
    return String(s??"").replace(/[&<>"']/g, c => ({
      "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"
    }[c]));
  }

  function setStatusChip(text, kind){
    const chip = $("#eoStatusChip");
    if(!chip) return;
    chip.textContent = text;
    chip.classList.remove("good","bad","warn");
    if(kind) chip.classList.add(kind);
  }

  function computeActiveCount(){
    let n = 0;
    ENGINEERS.forEach(e=>{
      const a = getEngineerActive(e);
      if(a.work) n++;
      if(a.checking) n++;
    });
    return n;
  }

  function getEngineerActive(engineer){
    const ids = state.queues[engineer] || [];
    let work = null, checking = null;
    for(const id of ids){
      const j = state.jobsById[id];
      if(!j) continue;
      if(j.mode === "work") work = j;
      if(j.mode === "checking") checking = j;
    }
    return { work, checking };
  }

  function tick(){
    const now = Date.now();
    const dt = now - state.timer.lastTs;
    state.timer.lastTs = now;

    let anyRunning = false;
    ENGINEERS.forEach(e=>{
      (state.queues[e]||[]).forEach(id=>{
        const j = state.jobsById[id];
        if(!j) return;
        if(j.mode === "work"){ j.workMs += dt; anyRunning = true; }
        else if(j.mode === "checking"){ j.checkMs += dt; anyRunning = true; }
      });
    });

    if(anyRunning){
      renderDashboard();
      renderQueues();
    } else {
      stopTicker();
      renderDashboard();
    }
  }

  function startTicker(){
    if(state.timer.intervalId) return;
    state.timer.lastTs = Date.now();
    state.timer.intervalId = window.setInterval(tick, 250);
  }
  function stopTicker(){
    if(!state.timer.intervalId) return;
    window.clearInterval(state.timer.intervalId);
    state.timer.intervalId = null;
  }
  function ensureTicker(){
    if(computeActiveCount() > 0) startTicker();
    else stopTicker();
  }

  // ---------------- Rendering ----------------
  function renderEngineerSelects(){
    const sel = $("#eoAssignEngineer");
    if(!sel) return;
    sel.innerHTML = ENGINEERS.map(e=>`<option value="${esc(e)}">${esc(e)}</option>`).join("");
  }

  function renderUnassigned(){
    const sel = $("#eoUnassignedSelect");
    const btn = $("#eoAssignBtn");
    if(!sel || !btn) return;

    if(state.unassigned.length === 0){
      sel.innerHTML = `<option value="">-- No unassigned jobs --</option>`;
      sel.disabled = true;
      btn.disabled = true;
      return;
    }

    sel.innerHTML = `<option value="">-- Select a job --</option>` + state.unassigned.map(j=>{
      const label = `${j.wo} — ${(j.jobName || j.partDesc || "").trim()} (Hrs: ${j.dept4hrs ?? ""})`;
      return `<option value="${j.id}">${esc(label)}</option>`;
    }).join("");
    sel.disabled = false;
    btn.disabled = !sel.value;
  }

  function renderDashboard(){
    const box = $("#eoDashboard");
    const chip = $("#eoActiveChip");
    if(!box || !chip) return;

    box.innerHTML = ENGINEERS.map(e=>{
      const { work, checking } = getEngineerActive(e);
      const has = !!work || !!checking;
      return `
        <div class="job-card" style="background: rgba(255,255,255,0.03);">
          <div class="job-row">
            <div class="job-main">
              <div class="job-title">${esc(e)}</div>
              <div class="job-meta">${has ? "" : "No active jobs"}</div>
            </div>
            <div class="job-actions" style="display:flex; gap:10px; flex-wrap:wrap; justify-content:flex-end;">
              ${work ? `<span class="pill active">WORK</span><span class="pill">${esc(work.wo)} • ${esc(fmt(work.workMs))}</span>` : `<span class="pill">WORK: —</span>`}
              ${checking ? `<span class="pill paused">CHECK</span><span class="pill">${esc(checking.wo)} • ${esc(fmt(checking.checkMs))}</span>` : `<span class="pill">CHECK: —</span>`}
            </div>
          </div>
        </div>
      `;
    }).join("");

    chip.textContent = `${computeActiveCount()} Active`;
  }

  function jobRowHTML(j){
    const a = getEngineerActive(j.engineer);
    const canClockIn = (j.mode === "idle") && !a.work;
    const canCheck = (j.mode === "work") && !a.checking;
    const canClockOut = (j.mode === "checking");

    const statusPill =
      j.mode === "work" ? `<span class="pill active">Working</span>` :
      j.mode === "checking" ? `<span class="pill paused">Checking</span>` :
      `<span class="pill">Queued</span>`;

    return `
      <div class="job-card" data-eo-id="${esc(j.id)}" style="background: rgba(255,255,255,0.03);">
        <div class="job-row">
          <div class="job-main">
            <div class="job-title">WO ${esc(j.wo)} — ${esc(j.jobName||"")}</div>
            <div class="job-meta">Hrs: ${esc(j.dept4hrs ?? "")} • Due: ${esc(j.dateDue||"")} ${j.partDesc ? "• "+esc(j.partDesc) : ""}</div>
          </div>
          <div class="job-actions" style="display:flex; gap:8px; align-items:center; flex-wrap:wrap; justify-content:flex-end;">
            ${statusPill}
            <span class="pill">Work ${esc(fmt(j.workMs))}</span>
            <span class="pill">Check ${esc(fmt(j.checkMs))}</span>
            <button type="button" data-eo-action="clockin" ${canClockIn ? "" : "disabled"}>Clock In</button>
            <button type="button" data-eo-action="checking" ${canCheck ? "" : "disabled"}>Checking</button>
            <button type="button" class="primary" data-eo-action="clockout" ${canClockOut ? "" : "disabled"}>Clock Out</button>
            <button type="button" class="danger" data-eo-action="remove" ${j.mode==="idle" ? "" : "disabled"}>Remove</button>
          </div>
        </div>
      </div>
    `;
  }

  function renderQueues(){
    const wrap = $("#eoQueues");
    const chip = $("#eoQueueChip");
    if(!wrap || !chip) return;

    let total = 0;
    ENGINEERS.forEach(e=> total += (state.queues[e]||[]).length);
    chip.textContent = `${total} Queued`;

    wrap.innerHTML = ENGINEERS.map(e=>{
      const ids = state.queues[e] || [];
      const collapsed = !!state.collapsed[e];
      const active = getEngineerActive(e);
      const badge = (active.work || active.checking) ? `<span class="chip warn">Active</span>` : `<span class="chip">Idle</span>`;
      const count = `<span class="chip">${ids.length} Jobs</span>`;
      const body = ids.length
        ? ids.map(id => state.jobsById[id]).filter(Boolean).map(jobRowHTML).join("")
        : `<div class="hint" style="margin:10px 0;">No jobs assigned.</div>`;

      return `
        <div class="card" style="margin:0 0 12px; background: rgba(255,255,255,0.02);">
          <div class="collapsibleHeader" data-eo-toggle="${esc(e)}" style="cursor:pointer;">
            <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
              <div class="sectionTitle" style="margin:0;"><h2 style="margin:0;">${esc(e)}</h2></div>
              ${badge}
              ${count}
            </div>
            <button type="button" class="collapseBtn chip" aria-expanded="${collapsed ? "false":"true"}">${collapsed ? "▸" : "▾"}</button>
          </div>
          <div class="collapsibleBody" style="${collapsed ? "display:none;" : "display:block;"}; margin-top:10px;">
            ${body}
          </div>
        </div>
      `;
    }).join("");
  }

  function renderCompleted(){
    const box = $("#eoCompleted");
    const chip = $("#eoCompletedChip");
    if(!box || !chip) return;

    chip.textContent = String(state.completed.length);

    if(state.completed.length === 0){
      box.innerHTML = `<div class="hint">No completed jobs yet (this session).</div>`;
      return;
    }

    box.innerHTML = state.completed.slice().reverse().map(rec=>{
      const j = rec.job || {};
      return `
        <div class="job-card" style="background: rgba(255,255,255,0.03);">
          <div class="job-row">
            <div class="job-main">
              <div class="job-title">WO ${esc(j.wo)} — ${esc(j.jobName||"")}</div>
              <div class="job-meta">Engineer: ${esc(rec.engineer)} • Hrs: ${esc(j.dept4hrs ?? "")} • Due: ${esc(j.dateDue||"")}</div>
            </div>
            <div class="job-actions" style="display:flex; gap:10px; flex-wrap:wrap; justify-content:flex-end;">
              <span class="pill">Work ${esc(fmt(rec.workMs))}</span>
              <span class="pill">Check ${esc(fmt(rec.checkMs))}</span>
            </div>
          </div>
        </div>
      `;
    }).join("");
  }

  function renderAll(){
    renderUnassigned();
    renderDashboard();
    renderQueues();
    renderCompleted();
    ensureTicker();
  }

  // ---------------- Actions ----------------
  function assignSelected(){
    const sel = $("#eoUnassignedSelect");
    const eng = $("#eoAssignEngineer");
    if(!sel || !eng) return;
    const id = Number(sel.value);
    if(!id) return;
    const engineer = eng.value;

    const job = state.unassigned.find(x=>x.id===id);
    if(!job) return;

    state.unassigned = state.unassigned.filter(x=>x.id!==id);

    job.engineer = engineer;
    job.mode = "idle";
    state.jobsById[job.id] = job;
    state.queues[engineer].push(job.id);

    setStatusChip(`Assigned WO ${job.wo} to ${engineer}`, "good");
    renderAll();
  }

  function removeFromQueue(jobId){
    const j = state.jobsById[jobId];
    if(!j || j.mode !== "idle") return;
    state.queues[j.engineer] = (state.queues[j.engineer]||[]).filter(x=>x!==jobId);
    delete state.jobsById[jobId];
    setStatusChip(`Removed WO ${j.wo} from ${j.engineer}`, "warn");
    renderAll();
    scheduleSave();
  }

  function clockIn(jobId){
    const j = state.jobsById[jobId];
    if(!j || j.mode !== "idle") return;
    if(getEngineerActive(j.engineer).work){
      setStatusChip(`${j.engineer} already has an active WORK job`, "bad");
      return;
    }
    j.mode = "work";
    setStatusChip(`Clocked IN: ${j.engineer} on WO ${j.wo}`, "good");
    renderAll();
    scheduleSave();
  }

  function startChecking(jobId){
    const j = state.jobsById[jobId];
    if(!j || j.mode !== "work") return;
    if(getEngineerActive(j.engineer).checking){
      setStatusChip(`${j.engineer} already has an active CHECKING job`, "bad");
      return;
    }
    j.mode = "checking";
    setStatusChip(`CHECKING: ${j.engineer} on WO ${j.wo}`, "warn");
    renderAll();
    scheduleSave();
  }

  function clockOut(jobId){
    const j = state.jobsById[jobId];
    if(!j || j.mode !== "checking") return;

    state.completed.push({ job: Object.assign({}, j), engineer: j.engineer, workMs: j.workMs, checkMs: j.checkMs, completedAt: Date.now() });
    state.queues[j.engineer] = (state.queues[j.engineer]||[]).filter(x=>x!==jobId);
    delete state.jobsById[jobId];

    setStatusChip(`Clocked OUT: ${j.engineer} finished WO ${j.wo}`, "good");
    renderAll();
    scheduleSave();
  }

  function toggleEngineer(engineer){
    state.collapsed[engineer] = !state.collapsed[engineer];
    renderQueues();
    scheduleSave();
  }

  // ---------------- Excel import ----------------
  async function importExcel(file){
    if(!file) return;
    if(typeof XLSX === "undefined"){
      setStatusChip("XLSX library not loaded (check script tag).", "bad");
      return;
    }

    setStatusChip("Importing…", "warn");

    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { type:"array" });
    const sheetName = wb.SheetNames[0];
    const ws = wb.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json(ws, { defval:"" });

    const jobs = rows.map(r=>{
      const wo = r.TextWONum || r.WO_NUM || r.WO || r.WO_NUMf || "";
      if(!String(wo).trim()) return null;
      const dept4hrs = (r.DEPT4HRS ?? r.DEPT4HRSf ?? "");
      return {
        id: state.nextId++,
        wo: String(wo).trim(),
        jobName: r.JOB_NAME || r.JobName || "",
        part: r.PARTf || r.PART || "",
        partDesc: r.PART_DESCRIPTION || r.PartDescription || "",
        dateDue: r.DATE_DUE || r.WO_HEAD_DATE_DUE || "",
        dept4hrs: dept4hrs,
        engineer: "",
        mode: "idle",
        workMs: 0,
        checkMs: 0
      };
    }).filter(Boolean);

    state.unassigned = jobs;
    setStatusChip(`Imported ${jobs.length} jobs`, jobs.length ? "good" : "bad");
    renderAll();
    scheduleSave();
  }

  // ---------------- Bindings ----------------
  function bind(){
    renderEngineerSelects();

    const file = $("#eoFileInput");
    const unSel = $("#eoUnassignedSelect");
    const assignBtn = $("#eoAssignBtn");

    file?.addEventListener("change", (e)=> importExcel(e.target.files && e.target.files[0]));
    unSel?.addEventListener("change", ()=> { if(assignBtn) assignBtn.disabled = !unSel.value; });
    assignBtn?.addEventListener("click", assignSelected);


    // Session controls
    $("#eoExportBtn")?.addEventListener("click", exportSession);
    $("#eoClearBtn")?.addEventListener("click", clearSession);
    const imp = $("#eoImportJsonInput");
    $("#eoImportBtn")?.addEventListener("click", ()=> imp && imp.click());
    imp?.addEventListener("change", (e)=> importSessionFromFile(e.target.files && e.target.files[0]));

    $("#eoQueues")?.addEventListener("click", (e)=>{
      const toggleHdr = e.target.closest("[data-eo-toggle]");
      if(toggleHdr){
        const eng = toggleHdr.getAttribute("data-eo-toggle");
        if(eng) toggleEngineer(eng);
        return;
      }

      const btn = e.target.closest("button[data-eo-action]");
      if(!btn) return;
      const card = e.target.closest("[data-eo-id]");
      if(!card) return;
      const id = Number(card.getAttribute("data-eo-id"));
      const action = btn.getAttribute("data-eo-action");

      if(action === "clockin") clockIn(id);
      if(action === "checking") startChecking(id);
      if(action === "clockout") clockOut(id);
      if(action === "remove") removeFromQueue(id);
    });

    const navBtn = document.getElementById("navEngineeringOutput");
    if(navBtn && !navBtn.dataset.eoBound){
      navBtn.dataset.eoBound = "1";
      navBtn.addEventListener("click", ()=> Promise.resolve().then(showPage));
    }
  }

  function boot(){
    if(!document.getElementById(PAGE_ID)) return;
    loadPersisted();
    bind();
    renderAll();
  }

  if(document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot, { once:true });
  else boot();

})();