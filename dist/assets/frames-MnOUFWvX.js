import{s as C}from"./backend-health-B3E4Q-oG.js";const r=s=>document.getElementById(s),n=s=>String(s??"").replace(/[&<>"']/g,i=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[i]),F={black:"#1f2937",white:"#f8fafc",silver:"#cbd5e1",gray:"#94a3b8",grey:"#94a3b8",red:"#dc2626",blue:"#2563eb",green:"#16a34a",yellow:"#eab308",orange:"#ea580c",brown:"#78350f"};function H(s){var h;const i=String(s||"").trim().toLowerCase(),o=(h=Object.entries(F).find(([v])=>i.includes(v)))==null?void 0:h[1];return o?`<span class="color-swatch" style="background:${o}"></span>`:""}function _(s){const i=String(s||"");return i.startsWith("data:image/")?i:""}function x(){try{const s=JSON.parse(localStorage.getItem("sentinel-frame-index")||"[]");return Array.isArray(s)?s:[]}catch{return[]}}let d=[];function I(s){const i=d[s];if(!i)return;const o=_(i.thumbnail);o&&(r("lightboxTitle").textContent=`FRAME ${String(i.number||0).padStart(3,"0")}`,r("lightboxImg").src=o,r("lightboxCaption").innerHTML=`${n(i.summary||"Frame captured.")}<small>${n(i.time||"")} · video ${n(i.videoTime??0)}s</small>`,r("lightbox").classList.add("open"))}function $(){var s;(s=r("lightbox"))==null||s.classList.remove("open")}function u(){var A,L;const s=(((A=r("frameSearch"))==null?void 0:A.value)||"").trim().toLowerCase(),i=(((L=r("objectFilter"))==null?void 0:L.value)||"").toLowerCase(),o=x(),h=o.reduce((t,c)=>t+(Array.isArray(c.toolActions)?c.toolActions.filter(l=>l&&l.name==="raise_security_alert").length:0),0),v=o.reduce((t,c)=>t+(Array.isArray(c.events)?c.events.length:0),0);r("statFrames")&&(r("statFrames").textContent=o.length),r("statAlerts")&&(r("statAlerts").textContent=h),r("statEvents")&&(r("statEvents").textContent=v),r("clearHistory")&&(r("clearHistory").disabled=o.length===0),d=o.filter(t=>{const c=Array.isArray(t.objects)?t.objects.filter(a=>a&&typeof a=="object"):[],l=Array.isArray(t.toolActions)?t.toolActions.filter(a=>a&&typeof a=="object"):[],b=Array.isArray(t.matchedTags)?t.matchedTags:[],m=[t.summary,t.time,b.join(" "),c.map(a=>`${a.label||""} ${a.color||""} ${a.plate||""} ${a.track_id??""}`).join(" "),l.map(a=>`${a.vehicle_type||""} ${a.vehicle_color||""} ${a.plate_number||""} ${a.message||""} ${a.details||""} ${a.evidence||""} ${a.severity||""}`).join(" ")].join(" ").toLowerCase(),p=!i||c.some(a=>String(a.label||"").toLowerCase().includes(i))||l.some(a=>String(a.vehicle_type||"").toLowerCase().includes(i));return(!s||m.includes(s))&&p}),r("resultCount").textContent=`${d.length} frame${d.length===1?"":"s"}`,r("frameResults").innerHTML=d.length?d.map((t,c)=>{const l=Array.isArray(t.objects)?t.objects.filter(e=>e&&typeof e=="object"):[],b=Array.isArray(t.events)?t.events.filter(e=>e&&typeof e=="object"):[],m=Array.isArray(t.toolActions)?t.toolActions.filter(e=>e&&typeof e=="object"):[],p=m.some(e=>e.name==="raise_security_alert"),a=_(t.thumbnail),g=`FRAME ${String(t.number||0).padStart(3,"0")}`,S=a?`<button type="button" class="thumb-wrap" data-preview-index="${c}" aria-label="Enlarge ${g}">
          <img src="${a}" alt="${n(g)} — ${n(t.summary||"Captured frame")}" loading="lazy">
          <span class="thumb-badge-tl">${g}</span>
          ${p?'<span class="thumb-badge-tr">ALERT</span>':""}
          <span class="thumb-badge-br">${n(t.videoTime??0)}s</span>
        </button>`:`<div class="thumb-wrap thumb-placeholder">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3" y="5" width="18" height="14" rx="2"></rect>
            <circle cx="8.5" cy="10" r="1.5"></circle>
            <path d="M21 15l-5-5L5 19"></path>
          </svg>
          <span>NO PREVIEW</span>
          <span class="thumb-badge-tl">${g}</span>
          ${p?'<span class="thumb-badge-tr">ALERT</span>':""}
          <span class="thumb-badge-br">${n(t.videoTime??0)}s</span>
        </div>`;return`<article class="history-card${p?" has-alert":""}">
      ${S}
      <div class="history-body">
        <div class="history-meta">
          <b>${g}</b>
          <span>${n(t.time||"")} · video ${n(t.videoTime??0)}s</span>
        </div>
        <h2>${n(t.summary||"Frame analyzed.")}</h2>
        ${Array.isArray(t.matchedTags)&&t.matchedTags.length||t.visionStatus==="skipped"?`<div class="tag-meta-row">
          ${Array.isArray(t.matchedTags)&&t.matchedTags.length?`<span class="tag-match-badge">MATCHED TAGS: ${n(t.matchedTags.join(", "))}</span>`:""}
          ${t.visionStatus==="skipped"?'<span class="tag-skip-badge">SKIPPED VLM · no tag match</span>':""}
        </div>`:""}
        <div class="history-objects">
          ${l.map(e=>`<span class="object-pill">${H(e.color)}${n(e.count||1)} × ${n([e.color,e.label].filter(Boolean).join(" "))}${e.track_id!=null?` · ID ${n(e.track_id)}`:""}${e.duration_seconds!=null?` · ${n(e.duration_seconds)}s`:""}${Number.isFinite(e.confidence)?` · ${Math.round(e.confidence*100)}%`:""}${e.plate?` · plate ${n(e.plate)}`:""}</span>`).join("")||'<span class="quiet">No objects identified</span>'}
        </div>
        ${b.length||m.length?`<div class="tool-events">
          ${b.map(e=>`<div class="tool-event"><b>${n(String(e.event_type||"event").replaceAll("_"," ").toUpperCase())}</b>Track ${n(e.track_id??"—")} · ${n(e.duration_seconds??0)}s duration</div>`).join("")}
          ${m.map(e=>{const y=e.name==="raise_security_alert"&&["low","medium","high"].includes(String(e.severity||"").toLowerCase())?String(e.severity).toLowerCase():"",k=y?`<span class="severity-pill severity-${y}">${y}</span>`:"",T=e.evidence?`<span class="alert-evidence">Evidence: ${n(e.evidence)}</span>`:"";return`<div class="tool-event ${e.name==="raise_security_alert"?"tool-alert":""}"><b>${e.name==="raise_security_alert"?"ALERT RAISED":e.name==="log_vehicle_entry"?"VEHICLE LOGGED":"EVENT LOGGED"}${k}</b>${n(e.message||e.details||[e.vehicle_color,e.plate_number].filter(Boolean).join(" · ")||"Security event")}${T}</div>`}).join("")}
        </div>`:""}
      </div>
    </article>`}).join(""):'<div class="history-empty">No matching frames found. Start surveillance on the monitor page to capture frame images.</div>'}var f;(f=r("frameResults"))==null||f.addEventListener("click",s=>{const i=s.target.closest("[data-preview-index]");i&&I(Number(i.dataset.previewIndex))});var j;(j=r("lightboxClose"))==null||j.addEventListener("click",$);var w;(w=r("lightbox"))==null||w.addEventListener("click",s=>{s.target===r("lightbox")&&$()});window.addEventListener("keydown",s=>{s.key==="Escape"&&$()});var E;(E=r("clearHistory"))==null||E.addEventListener("click",()=>{if(x().length){try{localStorage.removeItem("sentinel-frame-index")}catch{}u()}});r("frameSearch").oninput=u;r("objectFilter").onchange=u;window.addEventListener("storage",s=>{s.key==="sentinel-frame-index"&&u()});u();C();
