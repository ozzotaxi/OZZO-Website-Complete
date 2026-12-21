(() => {
  "use strict";
  const API = "https://ztrjxtoyrooxbtnegffz.supabase.co/functions/v1/analytics";
  const login = document.querySelector("[data-login]"), dashboard = document.querySelector("[data-dashboard]");
  const status = document.querySelector("[data-status]"), tokenKey = "ozzo_dashboard_session";
  let token = sessionStorage.getItem(tokenKey), range = localStorage.getItem("ozzo_dashboard_range") || "today", timer;
  const labels = {
    unique_visitors:"Unique visitors",total_visits:"Total visits",page_views:"Page views",book_clicks:"Book Now clicks",
    app_download_clicks:"Download App clicks",apple_download_clicks:"Apple link clicks",android_download_clicks:"Android link clicks",
    call_clicks:"Call Now clicks",quote_requests:"Quote requests",quote_completed:"Completed quotes",email_clicks:"Email clicks",drive_with_us:"Drive With Us"
  };
  async function call(route, body, auth = true) {
    const response = await fetch(`${API}/${route}`, { method:"POST", headers:{"content-type":"application/json",...(auth&&token?{authorization:`Bearer ${token}`}:{})}, body:JSON.stringify(body) });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401 && auth) signOut(false);
    if (!response.ok) throw new Error(data.error || "Request unavailable");
    return data;
  }
  function ukParts(date = new Date()) {
    const parts = new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/London",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(date);
    return Object.fromEntries(parts.map(p=>[p.type,p.value]));
  }
  function ukMidnight(year, month, day) {
    const estimate = new Date(Date.UTC(year,month-1,day));
    const hour = Number(new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/London",hour:"2-digit",hourCycle:"h23"}).format(estimate));
    return new Date(estimate.getTime() - (hour===23?-1:hour)*3600000);
  }
  function selectedDates() {
    const p=ukParts(), y=+p.year,m=+p.month,d=+p.day, today=ukMidnight(y,m,d), tomorrow=new Date(today); tomorrow.setUTCDate(tomorrow.getUTCDate()+1);
    if(range==="today") return [today,tomorrow];
    if(range==="yesterday"){const start=new Date(today);start.setUTCDate(start.getUTCDate()-1);return[start,today]}
    if(range==="week"){const start=new Date(today), weekday=Number(new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/London",weekday:"short"}).format(today)==="Sun"?7:new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/London",weekday:"short"}).format(today)==="Mon"?1:["Tue","Wed","Thu","Fri","Sat"].indexOf(new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/London",weekday:"short"}).format(today))+2);start.setUTCDate(start.getUTCDate()-weekday+1);return[start,tomorrow]}
    if(range==="month") return[ukMidnight(y,m,1),tomorrow];
    if(range==="year") return[ukMidnight(y,1,1),tomorrow];
    const form=document.querySelector("[data-custom]"), from=form.from.valueAsDate, to=form.to.valueAsDate;
    if(!from||!to) return[today,tomorrow]; const end=new Date(to);end.setUTCDate(end.getUTCDate()+1);return[from,end];
  }
  function rows(target, items) {
    const max=Math.max(1,...items.map(i=>i.value));
    document.querySelector(target).innerHTML=items.length?items.map(i=>`<div class="bar-row"><span title="${escapeHtml(i.label)}">${escapeHtml(i.label)}</span><div class="bar"><i style="width:${Math.max(2,i.value/max*100)}%"></i></div><strong>${i.value}</strong></div>`).join(""):"<p>No recorded activity in this period.</p>";
  }
  function escapeHtml(value){const d=document.createElement("div");d.textContent=String(value);return d.innerHTML}
  function draw(points){const canvas=document.querySelector("[data-chart]"),dpr=devicePixelRatio||1,w=canvas.clientWidth,h=190;canvas.width=w*dpr;canvas.height=h*dpr;const c=canvas.getContext("2d");c.scale(dpr,dpr);c.clearRect(0,0,w,h);c.strokeStyle="#2e2e36";for(let i=0;i<4;i++){c.beginPath();c.moveTo(0,20+i*45);c.lineTo(w,20+i*45);c.stroke()}if(!points.length)return;const max=Math.max(1,...points.flatMap(p=>[p.visitors,p.views])),step=points.length>1?w/(points.length-1):w;c.lineWidth=3;[["views","#ef202d"],["visitors","#27c86f"]].forEach(([key,color])=>{c.strokeStyle=color;c.beginPath();points.forEach((p,i)=>{const x=points.length>1?i*step:w/2,y=175-(p[key]/max)*150;i?c.lineTo(x,y):c.moveTo(x,y)});c.stroke()})}
  async function refresh(manual=false){const button=document.querySelector("[data-refresh]");if(manual){button.disabled=true;button.classList.remove("updated");button.classList.add("refreshing");button.setAttribute("aria-label","Refreshing visitor data")}try{status.textContent="Updating…";const [start,end]=selectedDates(),data=await call("data",{start:start.toISOString(),end:end.toISOString()});document.querySelector("[data-active]").textContent=data.totals.active;document.querySelector("[data-updated]").textContent=new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/London",hour:"2-digit",minute:"2-digit",second:"2-digit"}).format(new Date(data.generated_at));document.querySelector("[data-tiles]").innerHTML=Object.entries(labels).map(([key,label])=>`<button class="tile" data-detail="${key}"><span>${label}</span><strong>${data.totals[key]||0}</strong></button>`).join("");rows("[data-pages]",data.pages);rows("[data-sources]",data.sources);rows("[data-devices]",data.devices);draw(data.graph);status.textContent="";if(manual){button.classList.add("updated");button.textContent="Updated ✓";setTimeout(()=>{button.classList.remove("updated");button.textContent="Refresh"},1200)}}catch(error){status.textContent=error.message}finally{if(manual){button.disabled=false;button.classList.remove("refreshing");button.removeAttribute("aria-label")}}}
  function showDashboard(){localStorage.setItem("ozzo_staff","true");login.hidden=true;dashboard.hidden=false;document.querySelectorAll("[data-range]").forEach(b=>b.classList.toggle("active",b.dataset.range===range));document.querySelector("[data-custom]").hidden=range!=="custom";refresh();clearInterval(timer);timer=setInterval(refresh,60000)}
  function signOut(remote=true){const old=token;token=null;sessionStorage.removeItem(tokenKey);localStorage.removeItem("ozzo_staff");clearInterval(timer);dashboard.hidden=true;login.hidden=false;if(remote&&old){token=old;call("logout",{}).catch(()=>{}).finally(()=>{token=null})}}
  document.querySelector("[data-login-form]").addEventListener("submit",async e=>{e.preventDefault();const form=e.currentTarget,message=document.querySelector("[data-login-message]");try{message.textContent="Signing in…";const data=await call("login",{pin:form.pin.value},false);token=data.token;sessionStorage.setItem(tokenKey,token);form.reset();message.textContent="";showDashboard()}catch(error){message.textContent=error.message}});
  document.querySelector("[data-refresh]").onclick=()=>refresh(true);document.querySelector("[data-logout]").onclick=()=>signOut();
  document.querySelectorAll("[data-range]").forEach(button=>button.onclick=()=>{range=button.dataset.range;localStorage.setItem("ozzo_dashboard_range",range);document.querySelectorAll("[data-range]").forEach(b=>b.classList.toggle("active",b===button));document.querySelector("[data-custom]").hidden=range!=="custom";if(range!=="custom")refresh()});
  document.querySelector("[data-custom]").addEventListener("submit",e=>{e.preventDefault();refresh()});
  const dialog=document.querySelector("[data-pin-dialog]");document.querySelector("[data-change-pin]").onclick=()=>dialog.showModal();document.querySelector("[data-pin-form]").addEventListener("submit",async e=>{if(e.submitter?.value==="cancel")return; e.preventDefault();const form=e.currentTarget,message=form.querySelector("[data-pin-message]");try{await call("change-pin",{current_pin:form.current_pin.value,new_pin:form.new_pin.value});message.textContent="PIN changed successfully";form.reset();setTimeout(()=>dialog.close(),900)}catch(error){message.textContent=error.message}});
  if(token)showDashboard();
})();
