const $ = (id) => document.getElementById(id);
const loginPanel = $("login-panel");
const dashboard = $("dashboard");
const notice = $("notice");
const fmt = (value) => Number(value || 0).toLocaleString("en-US", { maximumFractionDigits: 2 });
const date = (d) => d.toISOString().slice(0, 10);
const end = new Date(); end.setUTCDate(end.getUTCDate() - 3);
const start = new Date(end); start.setUTCDate(start.getUTCDate() - 27);
$("start-date").value = date(start);
$("end-date").value = date(end);

function showNotice(message, error = false) {
  notice.textContent = message;
  notice.classList.remove("hidden", "error");
  if (error) notice.classList.add("error");
}
function clearNotice() { notice.classList.add("hidden"); }
async function request(url, options = {}) {
  const response = await fetch(url, { credentials: "same-origin", ...options });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);
  return body;
}
function showDashboard() {
  loginPanel.classList.add("hidden");
  dashboard.classList.remove("hidden");
  $("logout").classList.remove("hidden");
}
function drawChart(rows) {
  const canvas = $("gsc-chart");
  const ctx = canvas.getContext("2d");
  const width = canvas.clientWidth || 900;
  const height = 220;
  const ratio = window.devicePixelRatio || 1;
  canvas.width = width * ratio; canvas.height = height * ratio;
  ctx.scale(ratio, ratio);
  ctx.clearRect(0, 0, width, height);
  const pad = { left: 12, right: 12, top: 14, bottom: 28 };
  const chartW = width - pad.left - pad.right, chartH = height - pad.top - pad.bottom;
  const max = Math.max(1, ...rows.map((r) => Number(r.impressions || 0)));
  ctx.strokeStyle = "rgba(190,170,220,.13)"; ctx.lineWidth = 1;
  for (let i = 0; i < 4; i++) { const y = pad.top + chartH * i / 3; ctx.beginPath(); ctx.moveTo(pad.left,y); ctx.lineTo(width-pad.right,y); ctx.stroke(); }
  const points = rows.map((r, i) => ({ x: pad.left + (rows.length < 2 ? chartW/2 : chartW*i/(rows.length-1)), y: pad.top + chartH - Number(r.impressions || 0)/max*chartH }));
  if (points.length) {
    ctx.beginPath(); points.forEach((p,i) => i ? ctx.lineTo(p.x,p.y) : ctx.moveTo(p.x,p.y));
    ctx.strokeStyle = "#b99aff"; ctx.lineWidth = 2; ctx.stroke();
    const clicks = rows.map((r,i) => ({x:points[i].x,y:pad.top+chartH-Number(r.clicks||0)/max*chartH}));
    ctx.beginPath(); clicks.forEach((p,i) => i ? ctx.lineTo(p.x,p.y) : ctx.moveTo(p.x,p.y));
    ctx.strokeStyle = "#83e0b2"; ctx.lineWidth = 2; ctx.stroke();
  }
  ctx.fillStyle = "#9488a5"; ctx.font = "10px system-ui";
  ctx.fillText(rows[0]?.keys?.[0] || "", pad.left, height-7);
  ctx.textAlign = "right"; ctx.fillText(rows.at(-1)?.keys?.[0] || "", width-pad.right, height-7);
}
async function loadOverview() {
  clearNotice();
  $("refresh").disabled = true;
  try {
    const params = new URLSearchParams({siteUrl:$("site").value,startDate:$("start-date").value,endDate:$("end-date").value});
    const data = await request(`/dashboard/api/overview?${params}`);
    const rows = data.performance.rows || [];
    const totals = rows.reduce((a,r) => ({
      clicks:a.clicks+Number(r.clicks||0),
      impressions:a.impressions+Number(r.impressions||0),
      positionWeighted:a.positionWeighted+Number(r.position||0)*Number(r.impressions||0)
    }), {clicks:0,impressions:0,positionWeighted:0});
    $("clicks").textContent = fmt(totals.clicks);
    $("impressions").textContent = fmt(totals.impressions);
    $("ctr").textContent = totals.impressions ? (totals.clicks/totals.impressions*100).toFixed(1)+"%" : "0%";
    $("position").textContent = totals.impressions ? (totals.positionWeighted/totals.impressions).toFixed(1) : "—";
    $("gsc-range").textContent = `${data.performance.startDate} → ${data.performance.endDate}`;
    drawChart(rows);
    const sites = data.sites || [];
    const selected = $("site").value;
    $("site").replaceChildren(...sites.map((s) => { const o=document.createElement("option");o.value=s.siteUrl;o.textContent=s.siteUrl;o.selected=s.siteUrl===selected;return o; }));
    if (!sites.some(s => s.siteUrl === selected) && sites[0]) $("site").value = sites[0].siteUrl;
    $("ga4-property").replaceChildren(new Option("Choose a property",""), ...(data.ga4Properties||[]).map(p => new Option(`${p.displayName} · ${p.propertyId}`,p.propertyId)));
    const body = $("sitemaps"); body.replaceChildren();
    if (!data.sitemaps.length) body.append(Object.assign(document.createElement("tr"),{innerHTML:'<td colspan="5" class="muted">No sitemap submissions found.</td>'}));
    for (const sitemap of data.sitemaps) {
      const tr=document.createElement("tr");
      const cells=[sitemap.path, sitemap.errors==="0"?"Healthy":`${sitemap.errors||0} errors`, sitemap.contents?.reduce((n,c)=>n+Number(c.submitted||0),0) || "—", sitemap.contents?.reduce((n,c)=>n+Number(c.indexed||0),0) || "—", sitemap.errors ?? "—"];
      for (const value of cells) { const td=document.createElement("td");td.textContent=String(value);tr.append(td); }
      body.append(tr);
    }
    showDashboard();
    if (data.ga4Error) showNotice(data.ga4Error, true);
  } catch (err) {
    if (/login required/i.test(err.message)) { loginPanel.classList.remove("hidden"); dashboard.classList.add("hidden"); }
    else showNotice(err.message + (err.message.includes("reconnect") ? " Open /auth/google to reconnect Google." : ""), true);
  } finally { $("refresh").disabled = false; }
}
$("login-form").addEventListener("submit", async (event) => {
  event.preventDefault(); $("login-error").textContent = "";
  try {
    await request("/dashboard/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({adminKey:$("admin-key").value})});
    $("admin-key").value = ""; showDashboard(); await loadOverview();
  } catch(err) { $("login-error").textContent=err.message; }
});
$("refresh").addEventListener("click",loadOverview);
$("apply").addEventListener("click",loadOverview);
$("logout").addEventListener("click",async()=>{await request("/dashboard/logout",{method:"POST"});dashboard.classList.add("hidden");loginPanel.classList.remove("hidden");$("logout").classList.add("hidden");});
$("load-ga4").addEventListener("click",async()=>{
  const propertyId=$("ga4-property").value;
  if(!propertyId){showNotice("Choose a GA4 property first.",true);return;}
  try{
    clearNotice();
    const params=new URLSearchParams({propertyId,startDate:$("start-date").value,endDate:$("end-date").value});
    const report=await request(`/dashboard/api/ga4-report?${params}`);
    const sums=(report.rows||[]).reduce((acc,row)=>{(row.metricValues||[]).forEach((v,i)=>acc[i]=(acc[i]||0)+Number(v.value||0));return acc;},[]);
    $("sessions").textContent=fmt(sums[0]);$("users").textContent=fmt(sums[1]);$("pageviews").textContent=fmt(sums[2]);$("conversions").textContent=fmt(sums[3]);
  }catch(err){showNotice(err.message,true);}
});
loadOverview();