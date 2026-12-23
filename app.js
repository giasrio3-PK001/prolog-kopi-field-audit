const cfg = window.APP_CONFIG || {};
const seed = window.SEED_DATA || {sops:[], indicators:[], outlets:[], crews:[], audits:[], actions:[]};

let db = null;
let onlineMode = false;
let realtimeChannel = null;
let pendingEvidenceByIndicator = new Map();
let activeEvidenceSop = '';
const MAX_EVIDENCE_PER_INDICATOR = 10;
const MAX_EVIDENCE_FILE_BYTES = 15 * 1024 * 1024;

const state = {
  sops: seed.sops || [],
  indicators: seed.indicators || [],
  outlets: seed.outlets || [],
  crews: seed.crews || [],
  crewMasters: [],
  crewMasterError: '',
  audits: [],
  auditSessions: [],
  pendingAuditSessions: [],
  actions: [],
  sopProgress: [],
  sopImplementationProgress: [],
  sopImplementationHistory: [],
  roleChangeRequests: [],
  roleChangeError: '',
  accountRoleAccounts: [],
  accountRoleRequests: [],
  accountRoleError: '',
  roleRequestCrews: [],
  roleRequestCrewError: '',
  roleRequestCrewSource: '',
  crewEvaluationCases: [],
  notifications: [],
  crewEvaluationError: '',
  lastSync: null,
  selectedSop: seed.sops?.[0]?.code || null
};

let currentUserEmail = '';
let currentUserId = '';
let currentRole = 'UNKNOWN';
let currentUserOutletNames = new Set();
const MANAGEMENT_ROLES = new Set(['gm','om','hr','spv_area','spv_kitchen']);
function resolveRole(roles=[]){
  // Terima varias format penulisan, misalnya "SPV Area", "SPV-Area", atau "spv_area".
  const normalized = new Set((roles || []).map(role => norm(role).replace(/[\s-]+/g, '_')));
  if(normalized.has('gm')) return 'GM';
  if(normalized.has('om_hr_spv')) return 'OM_HR_SPV';
  if(normalized.has('om') && normalized.has('hr') && (normalized.has('spv_area') || normalized.has('spv'))) return 'OM_HR_SPV';
  if(normalized.has('om')) return 'OM';
  if(normalized.has('hr')) return 'HR';
  if(normalized.has('spv_area') || normalized.has('spv')) return 'SPV_AREA';
  if(normalized.has('spv_kitchen')) return 'SPV_KITCHEN';
  if(normalized.has('headbar')) return 'HEADBAR';
  return 'UNKNOWN';
}
function isManagementRole(role=currentRole){
  return role === 'OM_HR_SPV' || MANAGEMENT_ROLES.has(norm(role));
}
function scopeOutletsForCurrentUser(outlets=[]){
  if(isManagementRole()) return outlets;
  const allowedNames = new Set(Array.from(currentUserOutletNames).map(norm));
  return outlets.filter(outlet => allowedNames.has(norm(outlet.name)));
}
function canManageAccountRoles(role=currentRole){ return ['GM','OM','HR'].includes(role); }
function canViewAccountRoleManagement(role=currentRole){ return ['GM','OM','HR','SPV_AREA','SPV_KITCHEN'].includes(role); }
function canSubmitAccountRoleChange(role=currentRole){ return ['GM','OM','HR','SPV_AREA','SPV_KITCHEN'].includes(role); }
function allowedTabsForRole(role){
  // Headbar / Outlet Leader shares one role and cannot access management accounts.
  if(role==='HEADBAR') return ['dashboard','audit','rolechange','sopprogress'];
  if(role==='SPV_KITCHEN') return ['dashboard','audit','sop','coaching','performance','master','rolechange','accountmanagement'];
  if(role==='UNKNOWN') return ['dashboard','audit'];
  const tabs=['dashboard','audit','sop','sopprogress','coaching','performance','master','rolechange'];
  if(canViewAccountRoleManagement(role)) tabs.push('accountmanagement');
  return tabs;
}
function applyRoleAccess(){
  const allowed = allowedTabsForRole(currentRole);
  document.querySelectorAll('.tab').forEach(btn=>{
    const tab=btn.dataset.tab;
    btn.hidden=!allowed.includes(tab);
    btn.disabled=!allowed.includes(tab);
  });
  const roleTab=$('roleChangeTab');
  if(roleTab) roleTab.textContent=canApproveRoleRequests()?'Pengajuan & Approval':'Pengajuan Jabatan';
  const evaluationPanel=$('crewEvaluationWorkflow');
  if(evaluationPanel) evaluationPanel.hidden=!['GM','OM','HR','SPV_AREA','SPV_KITCHEN'].includes(currentRole);
  // Hide dashboard shortcut buttons to restricted modules for Headbar.
  const restrictedShortcuts=['goSopBtn'];
  restrictedShortcuts.forEach(id=>{const el=$(id);if(el)el.hidden=!canAccessTab('sop');});
  if(!allowed.includes(document.querySelector('.tab.active')?.dataset.tab||'')) switchTab('dashboard');
}
function canAccessTab(tab){ return allowedTabsForRole(currentRole).includes(tab); }

const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
const norm = v => String(v ?? '').trim().toLowerCase();
const today = () => new Date().toISOString().slice(0,10);
const nowTime = () => new Date().toTimeString().slice(0,5);
const dateKey = v => { const d = new Date(v); return isNaN(d) ? null : d.getTime(); };
const clamp = (n,min,max) => Math.min(max, Math.max(min,n));

function showToast(msg){
  const t = $('toast');
  if(!t) return;
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(()=>t.classList.remove('show'), 2600);
}

async function loadNotifications(){
  if(!db||!onlineMode||!currentUserId)return;
  try{
    const {data,error}=await db.from('user_notifications').select('id,event_key,notification_type,title,message,payload,created_at,read_at').eq('user_id',currentUserId).order('created_at',{ascending:false}).limit(30);
    if(error)throw error;
    state.notifications=Array.isArray(data)?data:[];
    renderNotificationBell();
  }catch(err){console.warn('Notifikasi belum dapat dimuat:',err?.message||err);}
}
function renderNotificationBell(){
  const slot=$('notificationSlot');if(!slot)return;
  const items=Array.isArray(state.notifications)?state.notifications:[];
  const unread=items.filter(x=>!x.read_at).length;
  slot.innerHTML='<button type="button" class="notification-bell" id="notificationBell" aria-label="Notifikasi"><svg viewBox="0 0 24 24" aria-hidden="true" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4"/></svg><span class="notification-count" '+(unread?'':'hidden')+'>'+unread+'</span></button><div class="notification-panel" id="notificationPanel" hidden><div class="notification-panel-head"><strong>Notifikasi</strong><button type="button" class="link-btn" id="notificationRefresh">Refresh</button></div><div class="notification-list">'+(items.length?items.map(n=>'<button type="button" class="notification-item '+(!n.read_at?'unread':'')+'" data-notification-id="'+esc(n.id)+'"><strong>'+esc(n.title)+'</strong><span>'+esc(n.message)+'</span><small>'+esc(new Date(n.created_at).toLocaleString('id-ID',{timeZone:'Asia/Jakarta'}))+'</small></button>').join(''):'<div class="notification-empty">Belum ada notifikasi.</div>')+'</div></div>';
  $('notificationBell')?.addEventListener('click',()=>{const p=$('notificationPanel');if(p)p.hidden=!p.hidden;});
  $('notificationRefresh')?.addEventListener('click',loadNotifications);
  slot.querySelectorAll('[data-notification-id]').forEach(btn=>btn.addEventListener('click',async()=>{
    const id=btn.dataset.notificationId;
    const {error}=await db.from('user_notifications').update({read_at:new Date().toISOString()}).eq('id',id).eq('user_id',currentUserId);
    if(error){showToast('Gagal menandai notifikasi: '+error.message);return;}
    await loadNotifications();
  }));
}
function statusFor(score){return score===5?'EXCELLENT':score===4?'GOOD':score===3?'COACHING':'BAD';}
function riskFor(score){return score<=2?'HIGH':score===3?'MEDIUM':'LOW';}
function coachingFor(score){return score<=3;}
function recommendationFor(score){
  return score===5?'Pertahankan standar & jadikan contoh':
    score===4?'Brief coaching bila perlu':
    score===3?'Coaching ulang + observasi berikutnya':'Perbaikan segera + follow-up';
}
function earlyWarningFor(score, recurring){return score<=2&&recurring?'CRITICAL':score<=2?'WARNING':score===3?'MONITOR':'NORMAL';}
function scoreBadge(score){
  const s = Number(score||0);
  return `<span class="badge ${s>=4?'ok':s===3?'warn':'bad'}">${esc(s.toFixed(1))}</span>`;
}
function statusBadge(status){
  const map = {LENGKAP:'ok',SELESAI:'ok',GOOD:'ok',EXCELLENT:'ok',PROSES:'warn','BELUM LENGKAP':'warn','BELUM MULAI':'bad','NOT STARTED':'bad',HIGH:'bad',MEDIUM:'warn',LOW:'ok',OPEN:'warn','ON PROGRESS':'warn',DONE:'ok',ACTIVE:'ok',AKTIF:'ok',INACTIVE:'bad',NONAKTIF:'bad',MONITOR:'warn',PENDING:'warn',APPROVED:'ok',REJECTED:'bad'};
  return `<span class="badge ${map[status]||'neutral'}">${esc(status)}</span>`;
}

function persistLocal(){
  localStorage.setItem('pk_audits', JSON.stringify(state.audits));
  localStorage.setItem('pk_actions', JSON.stringify(state.actions));
  localStorage.setItem('pk_audit_sessions_pending', JSON.stringify(state.pendingAuditSessions || []));
}

function restorePendingAuditSessions(){
  try{
    const cached=JSON.parse(localStorage.getItem('pk_audit_sessions_pending') || '[]');
    if(!Array.isArray(cached)) return;
    const merged=new Map((state.pendingAuditSessions || []).map(item=>[String(item?.session?.id||''),item]));
    for(const item of cached){
      const id=String(item?.session?.id||'');
      if(id && Array.isArray(item.indicators) && !merged.has(id)) merged.set(id,item);
    }
    state.pendingAuditSessions=Array.from(merged.values());
  }catch(err){
    console.warn('Antrean audit lokal tidak dapat dibaca:',err?.message||err);
  }
}

function mergePendingAuditSessionsIntoHistory(){
  for(const queued of state.pendingAuditSessions || []){
    const session=queued?.session;
    const id=String(session?.id||'');
    // LocalStorage is shared by accounts on the same device. Never expose one
    // user's pending audit in another authenticated user's history.
    if(!queued?.owner_user_id || String(queued.owner_user_id)!==String(currentUserId)) continue;
    if(!id || !Array.isArray(queued.indicators)) continue;
    if(!state.auditSessions.some(row=>String(row.id)===id)){
      state.auditSessions.unshift({...session,_pending:true});
    }
    if(!state.audits.some(row=>String(row.audit_group_id||'')===id)){
      const placeholders=queued.indicators.map((row,index)=>({
        ...row,
        id:'pending-'+id+'-'+index,
        created_at:new Date().toISOString(),
        _pendingSession:true
      }));
      state.audits=placeholders.concat(state.audits);
    }
  }
}

function seedLocal(){
  const la = JSON.parse(localStorage.getItem('pk_audits') || 'null');
  const lc = JSON.parse(localStorage.getItem('pk_actions') || 'null');
  const lp = JSON.parse(localStorage.getItem('pk_audit_sessions_pending') || '[]');
  state.pendingAuditSessions = Array.isArray(lp) ? lp : [];
  state.auditSessions = [];
  state.audits = Array.isArray(la) ? la : (seed.audits||[]).map((x,i)=>({...x,id:'seed-a-'+i,created_at:new Date(`${x.audit_date}T${x.audit_time||'08:00:00'}`).toISOString()}));
  state.actions = Array.isArray(lc) ? lc : (seed.actions||[]).map((x,i)=>({...x,id:'seed-c-'+i,created_at:new Date(`${x.action_date||today()}T08:00:00`).toISOString()}));
  persistLocal();
  rebuildSopProgress();
}

function rebuildSopProgress(){
  const map = new Map();
  for(const s of state.sops){
    const target = Number(s.indicator_count||0);
    const actual = state.indicators.filter(i=>i.sop_code===s.code).length;
    const pct = target ? +(actual/target*100).toFixed(2) : 0;
    map.set(s.code, {
      sop_code:s.code, sop_title:s.title, target, aktual:actual,
      selisih:Math.max(target-actual,0), completion_percentage:pct,
      status:actual===0?'BELUM MULAI':actual>=target?'LENGKAP':'PROSES'
    });
  }
  state.sopProgress = Array.from(map.values()).sort((a,b)=>a.sop_code.localeCompare(b.sop_code));
}

function hideBootScreen(){
  const gate=document.getElementById('appBootGate');
  if(gate) gate.hidden=true;
}

function setLoginProgress(message){
  const box=$('authError');
  if(box){
    box.textContent=message;
    box.style.display='block';
  }
  console.info('[Field Audit login]',message);
}

function withTimeout(promise,label,timeoutMs=18000){
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error(label+' timeout setelah '+Math.round(timeoutMs/1000)+' detik. Periksa koneksi atau respons Data API.')),timeoutMs);
    Promise.resolve(promise).then(
      value=>{clearTimeout(timer);resolve(value);},
      error=>{clearTimeout(timer);reject(error);}
    );
  });
}

async function checkedQuery(query,label,timeoutMs=18000){
  const result=await withTimeout(query,label,timeoutMs);
  if(result?.error) throw new Error(label+': '+result.error.message);
  return result || {data:[]};
}

async function initDB(){
  restorePendingAuditSessions();
  if(cfg.FORCE_LOCAL || !cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) return false;

  try{
    if(!db){
      setLoginProgress('Menghubungkan ke Supabase…');
      const mod=await withTimeout(
        import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm'),
        'Memuat Supabase client',
        18000
      );
      db=mod.createClient(cfg.SUPABASE_URL,cfg.SUPABASE_ANON_KEY,{
        auth:{persistSession:true,autoRefreshToken:true}
      });
    }

    setLoginProgress('Memeriksa sesi akun…');
    const sessionResult=await withTimeout(db.auth.getSession(),'Memeriksa sesi akun',12000);
    const session=sessionResult?.data?.session;
    if(!session?.user){
      onlineMode=false;
      showLoginScreen('Sesi login tidak ditemukan. Silakan login kembali.');
      return false;
    }

    currentUserEmail=session.user.email||'';
    currentUserId=session.user.id||'';

    setLoginProgress('Memeriksa role dan akses outlet…');
    const [roleResult,outletAccessResult]=await Promise.all([
      checkedQuery(db.from('user_roles').select('role').eq('user_id',session.user.id),'USER ROLE',15000),
      checkedQuery(
        db.from('outlet_access_assignments').select('outlet').eq('user_id',session.user.id).eq('is_active',true),
        'OUTLET ACCESS',
        15000
      )
    ]);

    currentRole=resolveRole((roleResult.data||[]).map(row=>row.role));
    if(currentRole==='UNKNOWN') throw new Error('Akun belum memiliki role aktif yang dikenali. Hubungi GM.');

    const activeOutletAssignments=outletAccessResult.data||[];
    currentUserOutletNames=new Set(activeOutletAssignments.map(row=>String(row.outlet||'').trim()).filter(Boolean));
    if(currentRole==='HEADBAR' && (activeOutletAssignments.length!==1 || currentUserOutletNames.size!==1)){
      throw new Error('Akun Headbar harus memiliki tepat satu outlet assignment aktif. Hubungi GM.');
    }
    applyRoleAccess();

    setLoginProgress('Memuat data operasional inti…');
    let outletsQuery=db.from('outlets').select('*');
    if(!isManagementRole()){
      const allowedOutlets=Array.from(currentUserOutletNames);
      outletsQuery=allowedOutlets.length
        ? outletsQuery.in('name',allowedOutlets)
        : outletsQuery.eq('name','__NO_ASSIGNED_OUTLET__');
    }

    // These tables are the minimum required to render the operational dashboard.
    // Fetch them concurrently and fail with the exact source label if one is unavailable.
    const [
      sops,indicators,outlets,crews,audits,auditSessions,actions,
      crewMastersResult,sopImplementationResult,sopImplementationHistoryResult
    ]=await Promise.all([
      checkedQuery(db.from('sops').select('*').order('code'),'SOP'),
      checkedQuery(db.from('indicators').select('*').order('sop_code').order('id'),'INDICATORS'),
      checkedQuery(outletsQuery.order('name'),'OUTLETS'),
      checkedQuery(db.from('current_crew_assignments').select('*').order('crew_id'),'CREWS'),
      checkedQuery(db.from('audits').select('*').order('created_at',{ascending:false}).limit(1000),'AUDITS'),
      checkedQuery(db.from('audit_sessions').select('*').order('created_at',{ascending:false}).limit(1000),'AUDIT_SESSIONS'),
      checkedQuery(db.from('coaching_actions').select('*').order('created_at',{ascending:false}).limit(500),'COACHING_ACTIONS'),
      checkedQuery(db.from('crews').select('*').order('crew_id'),'CREW MASTER',12000)
        .catch(error=>({data:[],error:{message:error.message}})),
      checkedQuery(db.from('sop_implementation_progress').select('*').order('updated_at',{ascending:false}),'SOP IMPLEMENTATION',12000)
        .catch(error=>({data:[],error:{message:error.message}})),
      checkedQuery(db.from('sop_implementation_progress_history').select('*').order('created_at',{ascending:false}).limit(100),'SOP IMPLEMENTATION HISTORY',12000)
        .catch(error=>({data:[],error:{message:error.message}}))
    ]);

    if(currentRole==='HEADBAR' && (outlets.data||[]).length!==1){
      throw new Error('Outlet assignment Headbar tidak cocok dengan data outlet aktif. Hubungi GM.');
    }

    state.sops=sops.data||[];
    state.indicators=indicators.data||[];
    state.outlets=scopeOutletsForCurrentUser(outlets.data||[]);
    state.crews=crews.data||[];
    state.crewMasterError=crewMastersResult.error?.message||'';
    state.crewMasters=crewMastersResult.data||[];
    if(!state.crewMasters.length && state.crews.length){
      if(!state.crewMasterError) state.crewMasterError='Tabel crews tidak mengembalikan baris master; daftar aktif diturunkan dari current_crew_assignments.';
      state.crewMasters=state.crews.map(c=>({
        crew_id:c.crew_id,
        name:c.name,
        position:c.master_position||c.assignment_position||c.position||'Staff',
        status:c.master_status||'Aktif'
      }));
    }
    state.audits=audits.data||[];
    state.auditSessions=auditSessions.data||[];
    state.actions=actions.data||[];
    state.sopImplementationProgress=sopImplementationResult.data||[];
    state.sopImplementationHistory=sopImplementationHistoryResult.data||[];
    if(crewMastersResult.error) console.warn('Crew master tidak dapat dibaca:',crewMastersResult.error.message);
    if(sopImplementationResult.error) console.warn('SOP Implementation belum dimuat:',sopImplementationResult.error.message);
    if(sopImplementationHistoryResult.error) console.warn('SOP Implementation History belum dimuat:',sopImplementationHistoryResult.error.message);

    mergePendingAuditSessionsIntoHistory();
    state.sopProgress=[];
    if(!state.sopProgress.length) rebuildSopProgress();
    initLookups();
    state.lastSync=new Date();
    onlineMode=true;

    // Complete login as soon as identity, access scope, and operational core data are ready.
    // Ancillary modules must never keep the login overlay open.
    renderAll();
    hideBootScreen();
    hideLoginScreen();
    showReleaseNotesIfNeeded();
    setConnection('• Realtime aktif','connection');
    subscribeRealtime();
    void loadNotifications();

    // Load role requests, account administration, and KPI in the background.
    // Failures here are isolated to their own panels and cannot block sign-in.
    const backgroundTasks=[
      ['Daftar crew pengajuan',()=>loadRoleRequestCrews()],
      ['Riwayat perubahan jabatan',()=>loadRoleChangeRequests()],
      ...(canViewAccountRoleManagement()?[['Role Management',()=>loadAccountRoleManagement()]]:[]),
      ['KPI dan evaluasi crew',()=>loadCrewKpi()]
    ];
    void Promise.allSettled(backgroundTasks.map(async([label,task])=>{
      try{
        await withTimeout(Promise.resolve().then(task),label,15000);
      }catch(error){
        console.warn(label+' belum selesai dimuat:',error?.message||error);
      }
    }));

    return true;
  }catch(err){
    console.warn('Supabase init gagal.',err);
    onlineMode=false;
    setConnection('• Koneksi Supabase gagal','connection');
    showLoginScreen('Supabase error: '+(err?.message||String(err)));
    return false;
  }
}

const CURRENT_RELEASE = {
  version: '2026.12.24.2',
  title: 'Notifikasi sesuai kewenangan Headbar',
  date: '24 Desember 2026',
  items: [
    {title:'Notifikasi audit lapangan',detail:'GM, OM, HR, dan SPV Area menerima notifikasi ketika Headbar / Outlet Leader berhasil mengirim audit.'},
    {title:'Notifikasi evaluasi KPI 90 hari',detail:'Notifikasi dikirim ketika crew memenuhi syarat evaluasi dan kasus promosi atau penurunan berhasil dibuat untuk ditindaklanjuti.'},
    {title:'Notifikasi khusus Headbar',detail:'Headbar hanya menerima hasil keputusan pengajuan crew Part Time menjadi Full Time di outletnya. Ikon notifikasi disederhanakan.'}
  ]
};

function showReleaseNotesIfNeeded(){
  if(!currentUserId) return false;
  const storageKey='pk_release_seen:'+currentUserId+':'+CURRENT_RELEASE.version;
  try{
    if(localStorage.getItem(storageKey)==='1') return false;
  }catch(error){
    console.warn('Status changelog tidak dapat dibaca:',error);
  }

  const old=document.getElementById('releaseNotesPopup');
  if(old) old.remove();

  const modal=document.createElement('div');
  modal.id='releaseNotesPopup';
  modal.setAttribute('role','dialog');
  modal.setAttribute('aria-modal','true');
  modal.setAttribute('aria-labelledby','releaseNotesTitle');
  modal.style.cssText='position:fixed;inset:0;z-index:100001;background:rgba(20,18,16,.66);display:flex;align-items:center;justify-content:center;padding:18px;backdrop-filter:blur(5px);overflow-y:auto';
  const items=CURRENT_RELEASE.items.map((item,index)=>
    '<div style="display:flex;gap:12px;padding:13px 0;border-bottom:1px solid #eee9e3">'+
      '<span style="flex:0 0 27px;height:27px;display:grid;place-items:center;border-radius:9px;background:#f3eee8;color:#765333;font-size:12px;font-weight:900">'+(index+1)+'</span>'+
      '<div><div style="font-size:14px;font-weight:800;color:#29231f">'+esc(item.title)+'</div>'+
      '<div style="margin-top:4px;font-size:12px;line-height:1.6;color:#746d66">'+esc(item.detail)+'</div></div>'+
    '</div>'
  ).join('');
  modal.innerHTML='<div style="width:100%;max-width:510px;max-height:min(88vh,720px);overflow:auto;background:#fff;border:1px solid #eee7df;border-radius:20px;padding:25px 24px 20px;box-shadow:0 24px 70px rgba(0,0,0,.25);font-family:inherit">'+
    '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:13px">'+
      '<div style="font-size:11px;letter-spacing:1.8px;font-weight:900;color:#98724e">PROLOG KOPI · RELEASE NOTES</div>'+
      '<span style="padding:5px 9px;border-radius:20px;background:#f5f1eb;color:#7a6046;font-size:10px;font-weight:800">VERSI '+esc(CURRENT_RELEASE.version)+'</span>'+
    '</div>'+
    '<h2 id="releaseNotesTitle" style="font-size:23px;line-height:1.25;margin:0;color:#24201c">'+esc(CURRENT_RELEASE.title)+'</h2>'+
    '<p style="margin:7px 0 13px;color:#8a8178;font-size:12px">'+esc(CURRENT_RELEASE.date)+' · Berikut pembaruan yang tersedia untuk akun Anda.</p>'+
    '<div>'+items+'</div>'+
    '<button id="releaseNotesContinue" type="button" style="width:100%;margin-top:19px;border:0;border-radius:11px;padding:14px;background:#29221d;color:#fff;font-size:14px;font-weight:800;cursor:pointer">Mengerti, masuk Dashboard</button>'+
    '<div style="margin-top:10px;text-align:center;color:#9a928a;font-size:10px">Informasi ini hanya ditampilkan sekali untuk setiap akun pada versi ini.</div>'+
  '</div>';
  document.body.appendChild(modal);

  const close=()=>{
    try{localStorage.setItem(storageKey,'1');}
    catch(error){console.warn('Status changelog tidak dapat disimpan:',error);}
    modal.remove();
  };
  modal.querySelector('#releaseNotesContinue').addEventListener('click',close);
  modal.querySelector('#releaseNotesContinue').focus();
  return true;
}

function showLoginScreen(message=''){
  hideBootScreen();
  let gate = $('authGate');

  if(!gate){
    gate = document.createElement('div');
    gate.id = 'authGate';

    gate.innerHTML = `
      <div style="
        position:fixed;
        inset:0;
        z-index:99999;
        background:#f5f7fa;
        display:flex;
        align-items:center;
        justify-content:center;
        padding:24px;
      ">
        <div style="
          width:100%;
          max-width:420px;
          background:#fff;
          border-radius:18px;
          padding:28px;
          box-shadow:0 20px 60px rgba(0,0,0,.12);
        ">
          <div style="font-size:24px;font-weight:800;margin-bottom:6px">
            PROLOG KOPI
          </div>

          <div style="font-size:14px;color:#667085;margin-bottom:24px">
            Field Audit · Login
          </div>

          <form id="authForm">
            <label style="display:block;font-size:13px;font-weight:700;margin-bottom:6px">
              Email
            </label>

            <input
              id="authEmail"
              type="email"
              autocomplete="username"
              required
              placeholder="email"
              style="
                width:100%;
                box-sizing:border-box;
                padding:12px 14px;
                border:1px solid #d0d5dd;
                border-radius:10px;
                margin-bottom:14px;
                font-size:14px;
              "
            >

            <label style="display:block;font-size:13px;font-weight:700;margin-bottom:6px">
              Password
            </label>

            <input
              id="authPassword"
              type="password"
              autocomplete="current-password"
              required
              placeholder="password"
              style="
                width:100%;
                box-sizing:border-box;
                padding:12px 14px;
                border:1px solid #d0d5dd;
                border-radius:10px;
                margin-bottom:14px;
                font-size:14px;
              "
            >

            <div
              id="authError"
              style="
                display:none;
                color:#b42318;
                background:#fef3f2;
                padding:10px 12px;
                border-radius:9px;
                font-size:13px;
                margin-bottom:14px;
              "
            ></div>

            <button
              id="authSubmit"
              type="submit"
              style="
                width:100%;
                border:0;
                border-radius:10px;
                padding:13px;
                font-size:14px;
                font-weight:800;
                cursor:pointer;
              "
            >
              Login
            </button>
          </form>
        </div>
      </div>
    `;

    document.body.appendChild(gate);

    $('authForm').addEventListener('submit', async e=>{
      e.preventDefault();

      const email = $('authEmail').value.trim();
      const password = $('authPassword').value;
      const errorBox = $('authError');
      const btn = $('authSubmit');

      errorBox.style.display = 'none';
      btn.disabled = true;
      btn.textContent = 'Login...';

      try{
        if(!db){
          const mod = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm');

          db = mod.createClient(
            cfg.SUPABASE_URL,
            cfg.SUPABASE_ANON_KEY,
            {
              auth:{
                persistSession:true,
                autoRefreshToken:true
              }
            }
          );
        }
        errorBox.textContent = 'Memproses login...';
        errorBox.style.display = 'block';

      const {error} = await db.auth.signInWithPassword({
      email,
      password
      });

      if(error) throw error;

      errorBox.textContent = 'Login Supabase berhasil, memuat data...';
      console.log('LOGIN: signInWithPassword berhasil');

      errorBox.textContent = 'Memuat data berhasil...';
      const ok = await initDB();

        if(!ok){
        return;
        }

        applyRoleAccess();
        renderAll();
        setConnection('• Realtime aktif','connection');

      }catch(err){
        console.warn('Login gagal:', err);

        errorBox.textContent = err?.message || 'Login gagal.';
        errorBox.style.display = 'block';

      }finally{
        btn.disabled = false;
        btn.textContent = 'Login';
      }
    });
  }

  gate.style.display = 'block';

  setConnection('• Login diperlukan','connection');
  const debugBox = $('authError');

if(debugBox && message){
  debugBox.textContent = message;
  debugBox.style.display = 'block';
}
}

function hideLoginScreen(){
  const gate = $('authGate');
  if(gate) gate.style.display = 'none';
}

function subscribeRealtime(){
  if(!db || realtimeChannel) return;
  realtimeChannel = db.channel('pk-live')
    .on('postgres_changes',{event:'*',schema:'public',table:'audits'},payload=>handleLive('audit',payload))
    .on('postgres_changes',{event:'*',schema:'public',table:'audit_sessions'},payload=>handleLive('auditSession',payload))
    .on('postgres_changes',{event:'*',schema:'public',table:'coaching_actions'},payload=>handleLive('action',payload))
    .on('postgres_changes',{event:'*',schema:'public',table:'sop_implementation_progress'},()=>loadSopImplementationProgress())
    .on('postgres_changes',{event:'*',schema:'public',table:'sop_implementation_progress_history'},()=>loadSopImplementationProgress())
    .on('postgres_changes',{event:'*',schema:'public',table:'role_change_requests'},()=>loadRoleChangeRequests())
    .on('postgres_changes',{event:'*',schema:'public',table:'account_role_change_requests'},()=>{if(canViewAccountRoleManagement())loadAccountRoleManagement();})
    .on('postgres_changes',{event:'*',schema:'public',table:'user_roles',filter:'user_id=eq.'+currentUserId},()=>refreshCurrentUserRole())
    .on('postgres_changes',{event:'*',schema:'public',table:'user_notifications',filter:'user_id=eq.'+currentUserId},()=>loadNotifications())
    .subscribe(status=>{
      if(status==='SUBSCRIBED') setConnection('● Realtime aktif','connection realtime');
    });
}

function handleLive(type,payload){
  const arr = type==='audit' ? state.audits : type==='auditSession' ? state.auditSessions : state.actions;
  const id = (payload.new || payload.old || {}).id;
  const i = arr.findIndex(x=>x.id===id);
  if(payload.eventType==='DELETE'){ if(i>=0) arr.splice(i,1); }
  else if(i>=0) arr[i] = {...arr[i],...payload.new};
  else arr.unshift(payload.new);
  state.lastSync = new Date();
  persistLocal();
  renderAll();
  if(type==='audit') loadCrewKpi();
}

function setConnection(text, cls='connection'){
  const el = $('connectionBadge');
  if(!el) return;
  el.textContent = text;
  el.className = cls;
}

async function saveAudit(record){
  if(onlineMode && db){
    const {data,error} = await db.from('audits').insert(record).select().single();
    if(error) throw error;
    state.audits.unshift(data);
  }else{
    state.audits.unshift({...record,id:crypto.randomUUID(),created_at:new Date().toISOString(),_pending:true});
    persistLocal();
  }
}

async function saveAction(record){
  if(onlineMode && db){
    const {data,error} = await db.from('coaching_actions').insert(record).select().single();
    if(error) throw error;
    state.actions.unshift(data);
  }else{
    state.actions.unshift({...record,id:crypto.randomUUID(),created_at:new Date().toISOString(),_pending:true});
    persistLocal();
  }
}

async function syncPending(){
  if(!onlineMode || !db){
    return {syncedSessions:0,pendingSessions:(state.pendingAuditSessions||[]).length};
  }
  let syncedSessions=0;
  for(const queued of [...(state.pendingAuditSessions||[])]){
    try{
      if(!queued?.owner_user_id || String(queued.owner_user_id)!==String(currentUserId)){
        console.warn('Antrean sesi audit ditahan: akun pembuat tidak cocok dengan akun yang sedang login.');
        continue;
      }
      const session={...queued.session};
      if(!session.id || !Array.isArray(queued.indicators) || !queued.indicators.length){
        throw new Error('Antrean sesi audit tidak lengkap; data lokal dipertahankan.');
      }

      // Replace each local data URL with its Storage path immediately and persist
      // it. If the next request fails, retries reuse the same paths.
      for(const row of queued.indicators){
        const localUrls=Array.isArray(row.evidence_urls)?[...row.evidence_urls]:(row.evidence_url?[row.evidence_url]:[]);
        for(let i=0;i<localUrls.length;i++){
          const url=localUrls[i];
          if(typeof url==='string'&&url.startsWith('data:image/')){
            const path=await uploadEvidence(url);
            localUrls[i]=path;
            row.evidence_urls=[...localUrls];
            row.evidence_url=localUrls[0]||null;
            persistLocal();
          }
        }
        row.evidence_urls=localUrls;
        row.evidence_url=localUrls[0]||null;
      }

      // Never delete evidence after invoking the RPC: a transport error can
      // occur after PostgreSQL committed. Keep this exact queue item for retry.
      const {data,error}=await db.rpc('create_audit_session_with_indicators',{
        p_session:session,p_indicators:queued.indicators
      });
      if(error)throw error;
      const result=typeof data==='string'?JSON.parse(data):data;
      if(!result?.session?.id||String(result.session.id)!==String(session.id)||!Array.isArray(result.indicators)){
        throw new Error('Format hasil sinkronisasi sesi tidak valid; antrean dipertahankan untuk retry.');
      }
      state.auditSessions=[result.session,...state.auditSessions.filter(x=>String(x.id)!==String(result.session.id))];
      state.audits=result.indicators.concat(state.audits.filter(x=>String(x.audit_group_id||'')!==String(result.session.id)));
      state.pendingAuditSessions=state.pendingAuditSessions.filter(x=>String(x?.session?.id)!==String(session.id));
      syncedSessions++;
      persistLocal();
    }catch(err){
      console.warn('Sync sesi audit tertunda; antrean dan UUID tetap dipertahankan:',err?.message||err);
    }
  }
  for(const item of state.audits.filter(x=>x._pending)){
    try{
      const copy = {...item}; delete copy._pending; delete copy.id; delete copy.created_at;
      const localUrls=Array.isArray(copy.evidence_urls) ? copy.evidence_urls : (copy.evidence_url ? [copy.evidence_url] : []);
      const uploadedUrls=[];
      for(const url of localUrls){
        uploadedUrls.push(typeof url==='string' && url.startsWith('data:image/') ? await uploadEvidence(url) : url);
      }
      copy.evidence_urls=uploadedUrls;
      copy.evidence_url=uploadedUrls[0] || null;
      const {data,error} = await db.from('audits').insert(copy).select().single();
      if(!error){ Object.assign(item,data); delete item._pending; }
      else console.warn('Sync audit tertunda:',error.message);
    }catch(err){console.warn('Upload/sync evidence tertunda:',err?.message||err);}
  }
  for(const item of state.actions.filter(x=>x._pending)){
    const copy = {...item}; delete copy._pending; delete copy.id; delete copy.created_at;
    const {data,error} = await db.from('coaching_actions').insert(copy).select().single();
    if(!error){ Object.assign(item,data); delete item._pending; }
  }
  persistLocal();
  return {syncedSessions,pendingSessions:(state.pendingAuditSessions||[]).length};
}

function setSelectOptions(select,items,valueFn,labelFn,placeholder){
  if(!select) return;
  select.innerHTML = (placeholder ? `<option value="">${esc(placeholder)}</option>` : '') + items.map(x=>`<option value="${esc(valueFn(x))}">${esc(labelFn(x))}</option>`).join('');
}

function initLookups(){
  setSelectOptions($('outlet'), state.outlets.filter(o=>o.status==='ACTIVE' || !o.status), o=>o.name, o=>o.name, 'Pilih outlet');
  if(isManagementRole()){
    setSelectOptions($('dashboardOutlet'), [{name:'ALL'}, ...state.outlets], o=>o.name, o=>o.name, null);
    $('dashboardOutlet').disabled = false;
  } else {
    const scopedDashboardOutlets = state.outlets.filter(o=>currentUserOutletNames.has(String(o.name||'').trim()));
    setSelectOptions($('dashboardOutlet'), scopedDashboardOutlets, o=>o.name, o=>o.name, null);
    $('dashboardOutlet').disabled = scopedDashboardOutlets.length === 1;
  }
  setSelectOptions($('actionOutlet'), state.outlets.filter(o=>o.status==='ACTIVE' || !o.status), o=>o.name, o=>o.name, 'Pilih outlet');
  setSelectOptions($('sop'), state.sops, s=>s.code, s=>`${s.code} — ${s.title}`, 'Pilih SOP');
  setSelectOptions($('actionSop'), state.sops, s=>s.code, s=>`${s.code} — ${s.title}`, 'Pilih SOP');
  const activeOutlets = state.outlets.filter(isActiveOutlet);
  setSelectOptions($('masterCrewOutlet'), activeOutlets, o=>o.name, o=>o.name, 'Pilih outlet');
  setSelectOptions($('crewMoveOutlet'), activeOutlets, o=>o.name, o=>o.name, 'Pilih outlet tujuan');
  setSelectOptions($('crewReactivateOutlet'), activeOutlets, o=>o.name, o=>o.name, 'Pilih outlet');
  updateCrewSelect('');
  updateActionCrewSelect('');
  updateIndicators('');
}

function updateCrewSelect(outlet){
  const arr = state.crews.filter(
    c => !outlet || c.outlet === outlet
  );

  setSelectOptions(
    $('crew'),
    arr,
    c => c.crew_id,
    c => {
      return `${c.name} - Staff`;
    },
    'Pilih crew'
  );

  $('position').value = '';
  $('crew').onchange = () => {
  const selected = state.crews.find(
    c => c.crew_id === $('crew').value
  );

  $('position').value = selected
    ? (
        selected.assignment_position ||
        selected.master_position ||
        selected.position ||
        ''
      )
    : '';
};
}

function updateActionCrewSelect(outlet){
  const arr = state.crews.filter(
    c => !outlet || c.outlet === outlet
  );

  setSelectOptions(
    $('actionCrew'),
    arr,
    c => c.name,
    c => c.name,
    'Pilih crew'
  );
}

function updateIndicators(code){
  if(code !== activeEvidenceSop){
    pendingEvidenceByIndicator.clear();
    activeEvidenceSop = code || '';
  }
  const arr = state.indicators.filter(i=>i.sop_code===code);
  const host=$('indicatorAuditList');
  if(!host)return;
  host.innerHTML=arr.map((i,idx)=>`<div class="indicator-audit-card" data-indicator-card="${idx}">
    <h3>${idx+1}. ${esc(i.indicator)}</h3>${i.priority==='HIGH'?'<div class="indicator-priority">PRIORITAS HIGH</div>':''}
    <div class="score-picker">${[5,4,3,2,1].map(s=>`<button type="button" class="score-btn" data-indicator-score="${idx}" data-score="${s}">${s}</button>`).join('')}</div>
    <div class="indicator-score-summary" data-summary="${idx}"></div>
    <details class="indicator-specific-fields" style="margin:10px 0;border:1px solid #eaecf0;border-radius:10px;padding:10px">
      <summary style="font-weight:750;font-size:12px;cursor:pointer">Temuan & tindakan khusus indikator (opsional)</summary>
      <div class="grid two" style="margin-top:10px">
        <label class="full">Temuan indikator<textarea rows="2" data-indicator-field="finding" placeholder="Temuan khusus pada indikator ini"></textarea></label>
        <label>Root cause<select data-indicator-field="root_cause"><option value="">Tidak diisi</option><option>SOP</option><option>Manpower</option><option>People</option><option>System Outlet</option></select></label>
        <label>Tipe diagnosis<select data-indicator-field="diagnosis_type"><option value="">Ikuti diagnosis sesi</option><option>Individual</option><option>Crew Pattern</option><option>Outlet Pattern</option><option>Area-wide</option></select></label>
        <label class="full">Detail root cause<textarea rows="2" data-indicator-field="root_cause_detail" placeholder="Penyebab khusus indikator"></textarea></label>
        <label class="full">Tindakan indikator<textarea rows="2" data-indicator-field="action" placeholder="Tindakan khusus indikator"></textarea></label>
        <label>PIC indikator<input data-indicator-field="pic_action" placeholder="PIC"></label>
        <label>Due date indikator<input type="date" data-indicator-field="due_date"></label>
        <label>Status follow-up<select data-indicator-field="follow_up"><option value="">Tidak diisi</option><option>DONE</option><option>OPEN</option><option>ON PROGRESS</option></select></label>
      </div>
    </details>
    <div class="indicator-evidence">
      <div class="indicator-evidence-title">Foto Evidence Indikator</div>
      <div class="indicator-evidence-actions">
        <button type="button" class="ghost-btn" data-evidence-camera="${idx}">📷 Ambil Foto</button>
        <button type="button" class="ghost-btn" data-evidence-gallery="${idx}">＋ Pilih dari Gallery</button>
      </div>
      <input class="evidence-file-input" type="file" accept="image/*" capture="environment" data-evidence-camera-input="${idx}" aria-label="Ambil foto indikator ${idx+1}">
      <input class="evidence-file-input" type="file" accept="image/*" multiple data-evidence-gallery-input="${idx}" aria-label="Pilih foto galeri indikator ${idx+1}">
      <div class="evidence-count" data-evidence-count="${idx}">Belum ada foto · Maksimal ${MAX_EVIDENCE_PER_INDICATOR} foto</div>
      <div class="evidence-thumbnails" data-evidence-preview="${idx}"></div>
    </div>
  </div>`).join('') || '<div class="empty">SOP ini belum memiliki indikator master.</div>';
  if($('indicatorAuditCount'))$('indicatorAuditCount').textContent=`${arr.length} indikator · Nilai dan foto diisi masing-masing indikator`;
  host.querySelectorAll('.score-btn').forEach(btn=>btn.addEventListener('click',()=>{
    const idx=btn.dataset.indicatorScore;
    host.querySelectorAll(`.score-btn[data-indicator-score="${idx}"]`).forEach(x=>x.classList.remove('active'));
    btn.classList.add('active');
    const score=Number(btn.dataset.score), summary=host.querySelector(`[data-summary="${idx}"]`);
    summary.innerHTML=`<div class="summary-box"><div class="summary-row"><span>Status</span>${statusBadge(statusFor(score))}</div><div class="summary-row"><span>Risiko</span>${statusBadge(riskFor(score))}</div><div class="summary-row"><span>Coaching</span><strong>${coachingFor(score)?'YA':'TIDAK'}</strong></div><div class="summary-row"><span>Rekomendasi</span><strong>${esc(recommendationFor(score))}</strong></div></div>`;
  }));
}

function initFormDefaults(){
  $('auditDate').value=today();
  $('auditTime').value=nowTime();
  $('actionDate').value=today();
  $('dueDate').value=today();
  $('actionDue').value=today();
}

function renderScoreSummary(score){
  const st=statusFor(score), risk=riskFor(score);
  $('scoreSummary').innerHTML=`
    <div class="summary-row"><span>Status</span>${statusBadge(st)}</div>
    <div class="summary-row"><span>Risiko</span>${statusBadge(risk)}</div>
    <div class="summary-row"><span>Butuh Coaching</span><strong>${coachingFor(score)?'YA':'TIDAK'}</strong></div>
    <div class="summary-row"><span>Rekomendasi</span><strong>${esc(recommendationFor(score))}</strong></div>`;
}

function currentRecurring(outlet,crew,sop){
  return state.audits.filter(a=>norm(a.outlet)===norm(outlet)&&norm(a.crew)===norm(crew)&&a.sop_code===sop&&Number(a.score)<=3).length>=1;
}
function recordsAuditFromForm(){
  const outlet=$('outlet').value, crewId=$('crew').value, sop=$('sop').value;
  const selectedCrew=state.crews.find(c=>String(c.crew_id)===String(crewId));
  const crew=selectedCrew?.name || '';
  const cards=[...document.querySelectorAll('#indicatorAuditList .indicator-audit-card')];
  const indicators=state.indicators.filter(i=>i.sop_code===sop);
  const scores=cards.map(card=>Number(card.querySelector('.score-btn.active')?.dataset.score||0));
  if(!outlet||!crewId||!crew||!sop||!indicators.length||scores.some(s=>!Number.isFinite(s)||(s!==0&&(s<1||s>5)))||!scores.some(s=>s>=1&&s<=5))return null;
  const sessionId=crypto.randomUUID();
  const recurring=currentRecurring(outlet,crew,sop);
  const diagnosisType=$('diagnosisType').value;
  const session={
    id:sessionId,audit_date:$('auditDate').value,audit_time:$('auditTime').value,
    outlet,crew_id:selectedCrew.crew_id,crew,position:$('position').value,shift:$('shift').value,
    sop_code:sop,auditor:$('auditor').value,
    main_finding:$('finding').value,main_root_cause:$('rootCause').value,
    main_root_cause_detail:$('rootCauseDetail').value,main_diagnosis_type:diagnosisType,
    main_action:$('action').value,main_pic:$('picAction').value,
    main_due_date:$('dueDate').value,main_follow_up:$('followUp').value,
    priority:scores.some(x=>x>0&&x<=2)?'HIGH':scores.some(x=>x===3)?'MEDIUM':'LOW',record_origin:'APP'
  };
  const rows=indicators.map((item,idx)=>{
    const score=scores[idx];
    if(score===0)return null;
    const card=cards[idx];
    const value=key=>card?.querySelector('[data-indicator-field="'+key+'"]')?.value?.trim()||'';
    const indicatorDiagnosis=value('diagnosis_type');
    return {
      audit_group_id:sessionId,crew_id:selectedCrew.crew_id,audit_date:session.audit_date,audit_time:session.audit_time,
      outlet,crew,position:session.position,shift:session.shift,sop_code:sop,indicator:item.indicator,score,
      status:statusFor(score),diagnosis:score>=4?'Standar terpenuhi':score===3?'Belum konsisten — perlu coaching':'Tidak memenuhi standar — perlu perbaikan segera',
      risk_level:riskFor(score),needs_coaching:coachingFor(score),recommendation:recommendationFor(score),
      finding:value('finding'),action:value('action'),pic_action:value('pic_action'),due_date:value('due_date'),
      follow_up:value('follow_up'),auditor:session.auditor,root_cause:value('root_cause'),
      root_cause_detail:value('root_cause_detail'),diagnosis_type:indicatorDiagnosis,recurring_issue:recurring,
      early_warning:earlyWarningFor(score,recurring),priority:score<=2?'HIGH':score===3?'MEDIUM':'LOW',
      scope:(indicatorDiagnosis||diagnosisType)==='Outlet Pattern'?'Outlet-wide':(indicatorDiagnosis||diagnosisType)==='Area-wide'?'Area-wide':'Individual',
      review_status:score<=3?'OPEN':'MONITOR',evidence_url:null,evidence_urls:[],_indicatorIndex:idx
    };
  }).filter(Boolean);
  // Session follow-up is an aggregate of indicator actions. A completed
  // session-level default must never hide an indicator that is still open.
  const indicatorStatuses=[...new Set(rows.map(r=>String(r.follow_up||'').trim().toUpperCase()).filter(Boolean))];
  if(indicatorStatuses.includes('ON PROGRESS')) session.main_follow_up='ON PROGRESS';
  else if(indicatorStatuses.includes('OPEN')) session.main_follow_up='OPEN';
  else if(indicatorStatuses.length && indicatorStatuses.every(x=>x==='DONE')) session.main_follow_up='DONE';
  return {session,indicators:rows};
}
$('auditForm').addEventListener('submit',async e=>{
  e.preventDefault();
  const uploadedEvidencePaths=[];
  const btn=e.submitter || e.target.querySelector('[type="submit"]');
  if(btn)btn.disabled=true;
  try{
    const payload=recordsAuditFromForm();
    if(!payload){showToast('Lengkapi identitas dan nilai minimal satu indikator SOP.');return;}
    const records=payload.indicators;
    const selectedIndexes=new Set(records.map(r=>r._indicatorIndex));
    for(const [idx,photos] of pendingEvidenceByIndicator.entries()){
      if(photos.length && !selectedIndexes.has(Number(idx))){
        showToast('Pilih nilai indikator yang memiliki foto evidence sebelum menyimpan.');return;
      }
    }
    if(!onlineMode && Array.from(pendingEvidenceByIndicator.values()).some(list=>list.length)){
      showToast('Foto evidence memerlukan koneksi internet. Audit tanpa foto tetap bisa disimpan offline.');return;
    }

    // Upload first, then persist the exact Storage paths and session UUID before
    // the RPC call. If the RPC response is lost after commit, retry uses the
    // same UUID and identical payload instead of creating a duplicate session.
    for(const rec of records){
      const photos=pendingEvidenceByIndicator.get(String(rec._indicatorIndex)) || [];
      const urls=[];
      if(onlineMode)for(const dataUrl of photos){
        const path=await uploadEvidence(dataUrl);
        urls.push(path);
        uploadedEvidencePaths.push(path);
      }
      rec.evidence_urls=urls;
      rec.evidence_url=urls[0]||null;
      delete rec._indicatorIndex;
    }

    const queueItem={owner_user_id:currentUserId||null,session:payload.session,indicators:records};
    state.pendingAuditSessions.push(queueItem);
    state.auditSessions=[{...queueItem.session,_pending:true},...state.auditSessions.filter(x=>String(x.id)!==String(queueItem.session.id))];
    const localRows=records.map((r,i)=>({...r,id:'pending-'+payload.session.id+'-'+i,created_at:new Date().toISOString(),_pendingSession:true}));
    state.audits=localRows.concat(state.audits.filter(x=>String(x.audit_group_id||'')!==String(payload.session.id)));
    persistLocal();

    if(onlineMode){
      await syncPending();
      const stillPending=state.pendingAuditSessions.some(x=>String(x?.session?.id)===String(queueItem.session.id));
      if(stillPending){
        showToast('Audit masuk antrean sinkronisasi. Jangan input ulang; sistem akan mencoba kembali.');
      }else{
        showToast('Sesi audit dan '+records.length+' indikator berhasil disinkronkan.');
      }
    }else{
      showToast('Sesi audit tersimpan offline dan menunggu sinkronisasi.');
    }

    e.target.reset();
    initFormDefaults();
    initLookups();
    pendingEvidenceByIndicator.clear();
    activeEvidenceSop='';
    persistLocal();
    renderAll();
  }catch(err){
    if(uploadedEvidencePaths.length) await cleanupUploadedEvidence(uploadedEvidencePaths);
    console.error(err);
    showToast('Gagal menyiapkan audit: '+(err.message||'error'));
  }finally{
    if(btn)btn.disabled=false;
  }
});

$('coachingForm').addEventListener('submit',async e=>{
  e.preventDefault();
  try{
    const rec={action_date:$('actionDate').value,outlet:$('actionOutlet').value,crew:$('actionCrew').value,sop_code:$('actionSop').value,
      finding:$('actionFinding').value,category:$('actionCategory').value,priority:$('actionPriority').value,action:$('actionText').value,
      pic:$('actionPic').value,due_date:$('actionDue').value,status:$('actionStatus').value,evidence_url:$('actionEvidence').value||null,
      supervisor_review:$('actionReview').value};
    await saveAction(rec); await syncPending(); showToast('Coaching action tersimpan');
    e.target.reset(); $('actionDate').value=today(); $('actionDue').value=today(); updateActionCrewSelect(''); renderAll();
  }catch(err){console.error(err);showToast('Gagal menyimpan coaching: '+(err.message||'error'));}
});

async function uploadEvidence(dataUrl){
  if(!db || !onlineMode || !currentUserId) throw new Error('Login dan koneksi internet diperlukan untuk upload foto evidence.');
  const blob=await (await fetch(dataUrl)).blob();
  const maxUploadBytes=5*1024*1024;
  if(blob.size>maxUploadBytes) throw new Error('Foto hasil kompresi melebihi batas 5 MB.');
  const fileName=`evidence/${currentUserId}/${Date.now()}-${crypto.randomUUID()}.jpg`;
  try{
    const {error}=await db.storage.from('audit-evidence').upload(fileName,blob,{contentType:'image/jpeg',upsert:false});
    if(error) throw error;
  }catch(err){
    // The upload may have reached Storage even if its response was lost.
    // This cleanup is safe only before the audit RPC; the DB policy rejects
    // deletion once the object is referenced by any audit row.
    await cleanupUploadedEvidence([fileName]);
    throw err;
  }
  // File berada di folder milik uploader; setelah terhubung ke audits,
  // Storage policy melarang penghapusan melalui klien.
  return fileName;
}

async function cleanupUploadedEvidence(paths=[]){
  const ownerPrefix=currentUserId?`evidence/${currentUserId}/`:'';
  const safePaths=[...new Set(paths.filter(path=>typeof path==='string' && ownerPrefix && path.startsWith(ownerPrefix)))];
  if(!safePaths.length || !db || !onlineMode) return;
  try{
    const {error}=await db.storage.from('audit-evidence').remove(safePaths);
    if(error) console.warn('Gagal membersihkan evidence yatim:',error.message);
  }catch(err){console.warn('Gagal membersihkan evidence yatim:',err?.message||err);}
}

const EVIDENCE_SIGNED_URL_TTL_SECONDS = 300;

function evidenceStoragePath(value){
  const stored=String(value||'').trim();
  if(!stored) return {kind:'none'};

  // Data URL/blob hanya digunakan untuk data lokal/offline.
  if(/^(data:image\/|blob:)/i.test(stored)) return {kind:'direct',url:stored};

  if(/^https?:\/\//i.test(stored)){
    try{
      const parsed=new URL(stored);
      const configuredOrigin=cfg.SUPABASE_URL ? new URL(cfg.SUPABASE_URL).origin : '';
      const trustedSupabaseHost = parsed.hostname.endsWith('.supabase.co');
      const markers=[
        '/storage/v1/object/public/audit-evidence/',
        '/storage/v1/object/sign/audit-evidence/',
        '/storage/v1/object/authenticated/audit-evidence/'
      ];

      // URL bukti dapat berasal dari project Production saat data dimigrasikan
      // ke Development. Hanya host Supabase resmi dan bucket audit-evidence
      // yang diterima; file tetap diambil melalui signed URL project aktif.
      if(parsed.origin===configuredOrigin || trustedSupabaseHost){
        for(const marker of markers){
          const index=parsed.pathname.indexOf(marker);
          if(index>=0){
            const encodedPath=parsed.pathname.slice(index+marker.length);
            try{
              const path=decodeURIComponent(encodedPath);
              if(isSafeEvidenceStoragePath(path)) return {kind:'path',path};
            }catch(_err){
              return {kind:'none'};
            }
          }
        }
      }

      return {kind:'direct',url:stored};
    }catch(err){
      console.warn('URL evidence lama tidak valid:',err?.message||err);
      return {kind:'none'};
    }
  }

  return {kind:'path',path:stored};
}

function isSafeEvidenceStoragePath(path){
  if(typeof path!=='string' || !path || path.startsWith('/') || path.includes('\\')) return false;
  if(/[\u0000-\u001f?#]/.test(path)) return false;
  const segments=path.split('/');
  if(segments.length<2 || segments[0]!=='evidence') return false;
  return segments.every(segment=>segment && segment!=='.' && segment!=='..');
}

async function evidenceDisplayUrl(value){
  const resolved=evidenceStoragePath(value);
  if(resolved.kind==='none') return '';
  if(resolved.kind==='direct') return resolved.url;
  if(!isSafeEvidenceStoragePath(resolved.path)) return '';
  if(!db || !onlineMode) return '';

  try{
    const {data,error}=await db.storage.from('audit-evidence')
      .createSignedUrl(resolved.path,EVIDENCE_SIGNED_URL_TTL_SECONDS);
    if(error) throw error;
    return data?.signedUrl || '';
  }catch(err){
    console.warn('Gagal membuat signed URL evidence:',err?.message||err);
    return '';
  }
}
function compressImage(file){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader(); reader.onload=()=>{const img=new Image(); img.onload=()=>{
      const max=1280,scale=Math.min(1,max/Math.max(img.width,img.height));
      const c=document.createElement('canvas'); c.width=Math.round(img.width*scale); c.height=Math.round(img.height*scale);
      const ctx=c.getContext('2d'); ctx.drawImage(img,0,0,c.width,c.height);
      const outletEl=$('outlet'), crewEl=$('crew');
      const outletName=outletEl?.selectedOptions?.[0]?.text||outletEl?.value||'Outlet';
      const crewName=crewEl?.selectedOptions?.[0]?.text||crewEl?.value||'Crew';
      const stamp=new Intl.DateTimeFormat('id-ID',{timeZone:'Asia/Jakarta',day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date())+' WIB';
      const bandH=Math.max(92,Math.round(c.height*.13));
      const pad=Math.max(16,Math.round(c.width*.025));
      ctx.fillStyle='rgba(0,0,0,.72)';ctx.fillRect(0,c.height-bandH,c.width,bandH);
      ctx.fillStyle='#fff';ctx.textBaseline='top';
      const f1=Math.max(16,Math.round(c.width*.027)), f2=Math.max(14,Math.round(c.width*.022));
      ctx.font='bold '+f1+'px Arial';ctx.fillText('PROLOG KOPI | FIELD AUDIT',pad,c.height-bandH+pad);
      ctx.font=f2+'px Arial';ctx.fillText('OUTLET: '+outletName,pad,c.height-bandH+pad+f1+6);
      ctx.fillText('CREW: '+crewName+'  |  '+stamp,pad,c.height-bandH+pad+f1+f2+12);
      resolve(c.toDataURL('image/jpeg',.75));
    }; img.onerror=reject; img.src=reader.result;}; reader.onerror=reject; reader.readAsDataURL(file);
  });
}
$('outlet').addEventListener('change',e=>updateCrewSelect(e.target.value));
$('crew').addEventListener('change',()=>{});
$('sop').addEventListener('change',e=>{
  const hasPhotos=Array.from(pendingEvidenceByIndicator.values()).some(list=>list.length);
  if(hasPhotos && !confirm('Mengganti SOP akan menghapus foto evidence yang belum disimpan. Lanjutkan?')){
    e.target.value=activeEvidenceSop;
    return;
  }
  updateIndicators(e.target.value);
});
$('actionOutlet').addEventListener('change',e=>updateActionCrewSelect(e.target.value));
$('coachingTable').addEventListener('change', async e => {
  const select = e.target.closest('.action-status');
  if (!select) return;

  const item = state.actions.find(
    a => String(a.id) === select.dataset.id
  );
  if (!item) return;

  if (!db || !onlineMode) {
    showToast('Koneksi Supabase belum aktif');
    renderAll();
    return;
  }

  try {
    const newStatus = select.value;
    const { data, error } = await db
      .from('coaching_actions')
      .update({ status: newStatus })
      .eq('id', item.id)
      .select()
      .single();

    if (error) throw error;

    Object.assign(item, data);
    showToast('Status coaching berhasil diperbarui');
    renderAll();
  } catch (err) {
    showToast('Gagal mengubah status: ' + (err?.message || 'error'));
    renderAll();
  }
});
function renderEvidencePreview(indicatorIndex){
  const host=$(`evidencePreview-${indicatorIndex}`) || document.querySelector(`[data-evidence-preview="${indicatorIndex}"]`);
  const count=$(`evidenceCount-${indicatorIndex}`) || document.querySelector(`[data-evidence-count="${indicatorIndex}"]`);
  if(!host || !count) return;
  const photos=pendingEvidenceByIndicator.get(String(indicatorIndex)) || [];
  count.textContent=`${photos.length} foto dipilih · Maksimal ${MAX_EVIDENCE_PER_INDICATOR} foto`;
  host.innerHTML=photos.map((src,photoIndex)=>`<div class="evidence-thumb">
    <a href="${esc(src)}" target="_blank" rel="noopener noreferrer"><img src="${esc(src)}" alt="Preview evidence ${photoIndex+1}"></a>
    <button type="button" class="evidence-remove" data-evidence-remove="${indicatorIndex}" data-photo-index="${photoIndex}" aria-label="Hapus foto ${photoIndex+1}">×</button>
    <span>Foto ${photoIndex+1}</span>
  </div>`).join('');
}

async function handleEvidenceFiles(input, indicatorIndex){
  const files=Array.from(input.files || []);
  if(!files.length) return;
  const key=String(indicatorIndex);
  const photos=pendingEvidenceByIndicator.get(key) || [];
  let added=0;
  try{
    for(const file of files){
      if(photos.length>=MAX_EVIDENCE_PER_INDICATOR){
        showToast(`Maksimal ${MAX_EVIDENCE_PER_INDICATOR} foto untuk setiap indikator.`);
        break;
      }
      if(!file.type || !file.type.startsWith('image/')){
        showToast(`File ${file.name} bukan gambar dan dilewati.`);
        continue;
      }
      if(file.size>MAX_EVIDENCE_FILE_BYTES){
        showToast(`File ${file.name} melebihi 15 MB dan dilewati.`);
        continue;
      }
      const compressed=await compressImage(file);
      photos.push(compressed);
      added++;
      pendingEvidenceByIndicator.set(key,photos);
      renderEvidencePreview(indicatorIndex);
    }
    if(added) showToast(`${added} foto ditambahkan ke indikator.`);
  }catch(err){
    console.error(err);
    showToast('Gagal memproses foto: '+(err.message||'error'));
  }finally{
    input.value='';
  }
}

const indicatorEvidenceHost=$('indicatorAuditList');
indicatorEvidenceHost?.addEventListener('click',e=>{
  const camera=e.target.closest('[data-evidence-camera]');
  if(camera){
    indicatorEvidenceHost.querySelector(`[data-evidence-camera-input="${camera.dataset.evidenceCamera}"]`)?.click();
    return;
  }
  const gallery=e.target.closest('[data-evidence-gallery]');
  if(gallery){
    indicatorEvidenceHost.querySelector(`[data-evidence-gallery-input="${gallery.dataset.evidenceGallery}"]`)?.click();
    return;
  }
  const remove=e.target.closest('[data-evidence-remove]');
  if(remove){
    const key=String(remove.dataset.evidenceRemove);
    const photos=pendingEvidenceByIndicator.get(key) || [];
    photos.splice(Number(remove.dataset.photoIndex),1);
    if(photos.length) pendingEvidenceByIndicator.set(key,photos);
    else pendingEvidenceByIndicator.delete(key);
    renderEvidencePreview(key);
  }
});
indicatorEvidenceHost?.addEventListener('change',e=>{
  const camera=e.target.closest('[data-evidence-camera-input]');
  const gallery=e.target.closest('[data-evidence-gallery-input]');
  const input=camera || gallery;
  if(input) handleEvidenceFiles(input, input.dataset.evidenceCameraInput ?? input.dataset.evidenceGalleryInput);
});

function getRangeDays(){return Number($('rangeFilter')?.value||30);}
function filterAudits(){
  const days=getRangeDays(), outlet=$('dashboardOutlet')?.value||'ALL', cutoff=Date.now()-days*86400000;
  return state.audits.filter(a=>{const t=dateKey(a.audit_date); return t!==null && t>=cutoff && (outlet==='ALL'||norm(a.outlet)===norm(outlet));});
}
function recentActions(){
  const outlet=$('dashboardOutlet')?.value||'ALL';
  return state.actions.filter(a=>outlet==='ALL'||norm(a.outlet)===norm(outlet));
}
function avg(arr){return arr.length?arr.reduce((s,a)=>s+Number(a.score||0),0)/arr.length:0;}
function actionSla(a){
  if(a.status==='DONE')return 'CLOSED';
  if(!a.due_date)return 'OPEN';
  // Compare calendar dates, not timestamps: the due date remains valid through that day.
  const dueParts=String(a.due_date).slice(0,10).split('-').map(Number);
  if(dueParts.length!==3||dueParts.some(n=>!Number.isFinite(n)))return 'OPEN';
  const dueDay=Date.UTC(dueParts[0],dueParts[1]-1,dueParts[2]);
  const now=new Date();
  const todayDay=Date.UTC(now.getFullYear(),now.getMonth(),now.getDate());
  const diff=Math.round((dueDay-todayDay)/86400000);
  if(diff<0)return 'OVERDUE';
  if(diff===0)return 'DUE TODAY';
  return diff<=2?'DUE SOON':'ON TRACK';
}
function masterSummary(){
  const target=state.sops.reduce((s,x)=>s+Number(x.indicator_count||0),0);
  const actual=state.indicators.length;
  const complete=state.sopProgress.filter(x=>Number(x.aktual||0)>=Number(x.target||0)).length;
  const notStarted=state.sopProgress.filter(x=>Number(x.aktual||0)===0).length;
  return {target,actual,percent:target?actual/target*100:0,complete,notStarted};
}

function priorityGapSessionKey(a){
  const groupId=String(a.audit_group_id||'').trim();
  if(groupId)return 'group:'+groupId;
  // Legacy records without a group ID: one inspection session is inferred
  // from the audit's date/time, outlet, crew, SOP and auditor.
  return ['legacy',a.audit_date||'',a.audit_time||'',norm(a.outlet),norm(a.crew),norm(a.sop_code),norm(a.auditor)].join('|');
}

function priorityGapStatus(score){
  if(score<=2)return 'CRITICAL';
  if(score<=3)return 'HIGH';
  if(score<4)return 'MEDIUM';
  return 'GOOD';
}

function priorityGapBadge(status){
  const cls=status==='CRITICAL'?'bad':status==='HIGH'?'bad':status==='MEDIUM'?'warn':status==='GOOD'?'ok':'neutral';
  return `<span class="badge ${cls}">${esc(status)}</span>`;
}

function buildPriorityGapStats(audits){
  const sopByCode=new Map(state.sops.map(s=>[String(s.code),s]));
  const grouped=new Map();
  (audits||[]).forEach(a=>{
    const score=Number(a.score),code=String(a.sop_code||'');
    if(!Number.isFinite(score)||score<1||score>5||!sopByCode.has(code))return;
    if(!grouped.has(code))grouped.set(code,[]);
    grouped.get(code).push(a);
  });
  return Array.from(grouped.entries()).map(([code,records])=>{
    const sop=sopByCode.get(code);
    const score=avg(records);
    const sessions=new Set(records.map(priorityGapSessionKey));
    const outlets=new Set(records.map(a=>norm(a.outlet)).filter(Boolean));
    return {
      sop_code:code,
      sop_title:sop?.title||code,
      records,
      score,
      gap:Math.max(0,4-score),
      status:priorityGapStatus(score),
      sessions:sessions.size,
      outletCount:outlets.size,
      indicatorCount:new Set(records.map(a=>norm(a.indicator)).filter(Boolean)).size,
      criticalRatings:records.filter(a=>Number(a.score)<=2).length,
      coachingRatings:records.filter(a=>Number(a.score)<=3).length,
      recurringCount:records.filter(a=>a.recurring_issue===true||String(a.recurring_issue).toLowerCase()==='true').length
    };
  });
}

function renderPriorityGap(audits){
  const host=$('sopTable');
  if(!host)return;
  const stats=buildPriorityGapStats(audits);
  if(!stats.length){
    host.innerHTML='<div class="empty">Belum tersedia hasil audit yang valid pada periode dan outlet terpilih. Coba ubah rentang waktu atau outlet.</div>';
    return;
  }

  const count=status=>stats.filter(s=>s.status===status).length;
  const summaryCard=(label,value,color,bg,desc)=>
    `<div style="border:1px solid #eaecf0;border-radius:11px;background:${bg};padding:10px;min-width:0">`+
      `<div style="font-size:10px;font-weight:800;letter-spacing:.4px;color:${color}">${label}</div>`+
      `<div style="font-size:23px;font-weight:850;color:#101828;margin:3px 0">${value}</div>`+
      `<div style="font-size:10px;color:#667085;line-height:1.35">${desc}</div></div>`;

  const ranked=stats.filter(s=>s.status!=='GOOD').sort((a,b)=>
    (b.gap-a.gap)||
    (b.recurringCount-a.recurringCount)||
    (b.criticalRatings-a.criticalRatings)||
    (b.sessions-a.sessions)||
    a.sop_code.localeCompare(b.sop_code)
  );
  const top=ranked.slice(0,8);
  const summary=
    '<div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-bottom:12px">'+
      summaryCard('CRITICAL',count('CRITICAL'),'#b42318','#fff5f4','Avg score 1.00–2.00')+
      summaryCard('HIGH',count('HIGH'),'#c2410c','#fff7ed','Avg score 2.01–3.00')+
      summaryCard('MEDIUM',count('MEDIUM'),'#a16207','#fffbeb','Avg score 3.01–3.99')+
      summaryCard('GOOD',count('GOOD'),'#15803d','#f0fdf4','Avg score ≥ 4.00')+
    '</div>';
  const rangeNote=`Analisis ${stats.length} SOP yang memiliki hasil audit · Target performa 4.00/5`;
  const list=top.map((s,index)=>
    `<div class="row-card clickable" role="button" tabindex="0" data-priority-gap-sop="${esc(s.sop_code)}">`+
      `<div class="row-main"><div><div class="row-title">${index+1}. ${esc(s.sop_code)}</div><div class="row-sub">${esc(s.sop_title)}</div></div>${priorityGapBadge(s.status)}</div>`+
      `<div class="mini-metrics"><span class="mini">Avg ${s.score.toFixed(2)}/5</span><span class="mini">Gap ${s.gap.toFixed(2)}</span><span class="mini">${s.sessions} sesi</span><span class="mini">${s.outletCount} outlet</span></div>`+
      `<div class="bar"><span style="width:${clamp(s.score/5*100,0,100).toFixed(1)}%"></span></div>`+
      `<div class="row-sub">${s.criticalRatings} nilai kritis (1–2) · ${s.coachingRatings} nilai ≤3${s.sessions<3?' · Data terbatas':''}</div>`+
      '<div style="font-size:11px;font-weight:750;color:#694d35;margin-top:8px">Lihat Detail Gap →</div></div>'
  ).join('');

  host.innerHTML=summary+
    `<div style="font-size:11px;color:#667085;margin:0 0 9px">${esc(rangeNote)}</div>`+
    (list||'<div class="empty">Tidak ditemukan gap performa pada periode dan outlet terpilih. Semua SOP yang diaudit sudah mencapai target.</div>')+
    (ranked.length>8?`<div class="save-note">Menampilkan 8 dari ${ranked.length} SOP yang belum mencapai target.</div>`:'');

  host.querySelectorAll('[data-priority-gap-sop]').forEach(el=>{
    el.addEventListener('click',()=>openPriorityGapDetail(el.dataset.priorityGapSop));
    el.addEventListener('keydown',e=>{
      if(e.key==='Enter'||e.key===' '){e.preventDefault();openPriorityGapDetail(el.dataset.priorityGapSop);}
    });
  });
}

function openPriorityGapDetail(sopCode){
  const rows=filterAudits().filter(a=>String(a.sop_code||'')===String(sopCode)&&Number(a.score)>=1&&Number(a.score)<=5);
  const stats=buildPriorityGapStats(rows).find(s=>s.sop_code===String(sopCode));
  if(!stats){showToast('Data audit SOP ini tidak tersedia pada filter terpilih.');return;}

  const indicators=state.indicators.filter(i=>String(i.sop_code)===String(sopCode));
  const indicatorStats=indicators.map(ind=>{
    const records=rows.filter(a=>norm(a.indicator)===norm(ind.indicator));
    return {indicator:ind.indicator,priority:ind.priority,records,score:records.length?avg(records):null};
  }).sort((a,b)=>{
    if(a.score===null&&b.score!==null)return 1;
    if(a.score!==null&&b.score===null)return -1;
    return (a.score??99)-(b.score??99);
  });

  const outletMap=new Map();
  rows.forEach(a=>{
    const key=String(a.outlet||'Tidak diketahui');
    if(!outletMap.has(key))outletMap.set(key,[]);
    outletMap.get(key).push(a);
  });
  const outlets=Array.from(outletMap.entries()).map(([name,records])=>{
    const sessions=new Set(records.map(priorityGapSessionKey));
    const score=avg(records);
    return {name,records,score,gap:Math.max(0,4-score),sessions:sessions.size};
  }).sort((a,b)=>(b.gap-a.gap)||a.name.localeCompare(b.name));

  const history=rows.slice().sort((a,b)=>
    String(b.audit_date||'').localeCompare(String(a.audit_date||''))||
    String(b.audit_time||'').localeCompare(String(a.audit_time||''))
  ).slice(0,10);
  const limited=stats.sessions<3;
  const modal=document.getElementById('priorityGapDetailModal')||document.createElement('div');
  modal.id='priorityGapDetailModal';
  modal.setAttribute('role','dialog');
  modal.setAttribute('aria-modal','true');
  modal.style.cssText='position:fixed;inset:0;z-index:99998;background:rgba(15,23,42,.68);display:flex;align-items:center;justify-content:center;padding:12px;overflow:auto;backdrop-filter:blur(3px)';

  const outletHtml=outlets.map(o=>
    `<div class="priority-gap-detail-row" style="border:1px solid #eaecf0;border-radius:11px;padding:11px;margin-bottom:8px">`+
      `<div style="display:flex;justify-content:space-between;gap:8px;align-items:center;flex-wrap:wrap"><strong>${esc(o.name)}</strong><strong>${o.score.toFixed(2)}/5</strong></div>`+
      `<div style="font-size:11px;color:#667085;margin-top:5px">Gap ${o.gap.toFixed(2)} · ${o.sessions} sesi · ${o.records.length} penilaian indikator</div>`+
      `<div class="bar" style="margin-top:8px"><span style="width:${clamp(o.score/5*100,0,100).toFixed(1)}%"></span></div>`+
      `<button type="button" class="link-btn" data-gap-outlet="${esc(o.name)}">Filter dashboard ke outlet ini →</button></div>`
  ).join('');

  const indicatorHtml=indicatorStats.map(ind=>{
    const label=ind.score===null?'BELUM DINILAI':priorityGapStatus(ind.score);
    const badge=ind.score===null?'<span class="badge neutral">BELUM DINILAI</span>':priorityGapBadge(label);
    return `<div style="border:1px solid #eaecf0;border-radius:11px;padding:10px;margin-bottom:8px">`+
      `<div style="display:flex;justify-content:space-between;gap:8px;align-items:center;flex-wrap:wrap"><strong style="font-size:13px">${esc(ind.indicator)}</strong>${badge}</div>`+
      `<div style="font-size:11px;color:#667085;margin-top:5px">`+
      (ind.score===null?'Belum ada histori penilaian':`Avg ${ind.score.toFixed(2)}/5 · ${ind.records.length} kali dinilai · ${ind.records.filter(a=>Number(a.score)<=3).length} nilai ≤3`)+
      (ind.priority==='HIGH'?' · Master priority HIGH':'')+'</div></div>';
  }).join('');

  const historyHtml=history.map(a=>
    `<div style="border:1px solid #eaecf0;border-radius:10px;padding:10px;margin-bottom:8px;display:flex;justify-content:space-between;gap:10px;align-items:center;flex-wrap:wrap">`+
      `<div><strong style="font-size:12px">${esc(a.audit_date||'—')} ${esc(a.audit_time||'')}</strong>`+
      `<div style="font-size:11px;color:#667085;margin-top:4px">${esc(a.outlet||'—')} · ${esc(a.crew||'—')} · ${esc(a.indicator||'—')}</div></div>`+
      `<div style="display:flex;align-items:center;gap:8px">${scoreBadge(a.score)}${a.id?`<button type="button" class="ghost-btn" data-gap-audit="${esc(a.id)}">Detail Audit</button>`:''}</div></div>`
  ).join('');

  modal.innerHTML=
    '<div style="background:#fff;color:#101828;width:100%;max-width:900px;max-height:94vh;overflow:auto;border-radius:17px;padding:clamp(15px,3vw,24px);box-shadow:0 20px 60px rgba(0,0,0,.25)">'+
      '<div style="position:sticky;top:-1px;z-index:5;background:rgba(255,255,255,.97);display:flex;align-items:center;justify-content:space-between;gap:12px;padding:5px 0 14px;border-bottom:1px solid #eaecf0;margin-bottom:18px">'+
        '<div><div style="font-size:11px;color:#98734f;font-weight:800;letter-spacing:1px">PROLOG KOPI · OPERATIONAL GAP</div><h2 style="font-size:20px;margin:4px 0 0">Gap Analysis · '+esc(stats.sop_code)+'</h2><div style="font-size:12px;color:#667085;margin-top:4px">'+esc(stats.sop_title)+'</div></div>'+
        '<button type="button" class="primary-btn" data-gap-close>Tutup ✕</button></div>'+
      '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px">'+priorityGapBadge(stats.status)+(limited?'<span class="badge warn">DATA TERBATAS · '+stats.sessions+' SESI</span>':'<span class="badge ok">SAMPEL ≥ 3 SESI</span>')+'</div>'+
      '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(125px,1fr));gap:9px">'+
        '<div class="kpi"><div class="v">'+stats.score.toFixed(2)+'</div><div class="l">Avg Score / 5</div></div>'+
        '<div class="kpi"><div class="v">'+stats.gap.toFixed(2)+'</div><div class="l">Gap ke target 4.00</div></div>'+
        '<div class="kpi"><div class="v">'+stats.sessions+'</div><div class="l">Sesi audit</div></div>'+
        '<div class="kpi"><div class="v">'+stats.records.length+'</div><div class="l">Penilaian indikator</div></div>'+
        '<div class="kpi"><div class="v">'+stats.outletCount+'</div><div class="l">Outlet terdampak</div></div></div>'+
      (limited?'<div class="empty" style="margin-top:12px">Data masih terbatas. Gunakan hasil ini sebagai sinyal awal, bukan kesimpulan final performa SOP.</div>':'')+
      '<section style="margin-top:20px"><h3 style="font-size:14px;margin:0 0 10px;color:#694d35">01 · OUTLET BREAKDOWN</h3>'+(outletHtml||'<div class="empty">Belum ada data outlet.</div>')+'</section>'+
      '<section style="margin-top:20px"><h3 style="font-size:14px;margin:0 0 10px;color:#694d35">02 · INDIKATOR SOP</h3><div style="font-size:11px;color:#667085;margin-bottom:9px">Indikator diurutkan dari nilai rata-rata terendah. Indikator tanpa audit tetap ditampilkan sebagai belum dinilai.</div>'+(indicatorHtml||'<div class="empty">Master indikator belum tersedia.</div>')+'</section>'+
      '<section style="margin-top:20px"><h3 style="font-size:14px;margin:0 0 10px;color:#694d35">03 · RIWAYAT AUDIT TERAKHIR</h3>'+(historyHtml||'<div class="empty">Belum ada histori audit.</div>')+'</section></div>';

  const close=()=>{
    document.removeEventListener('keydown',onKey);
    modal.remove();
  };
  const onKey=e=>{if(e.key==='Escape')close();};
  modal.__priorityGapClose=close;
  modal.addEventListener('click',e=>{
    if(e.target===modal||e.target.closest('[data-gap-close]')){close();return;}
    const auditButton=e.target.closest('[data-gap-audit]');
    if(auditButton){
      const audit=state.audits.find(a=>String(a.id)===String(auditButton.dataset.gapAudit));
      if(audit){close();showAuditDetail(audit);}
      return;
    }
    const outletButton=e.target.closest('[data-gap-outlet]');
    if(outletButton){
      const outlet=outletButton.dataset.gapOutlet;
      const select=$('dashboardOutlet');
      if(select&&[...select.options].some(option=>option.value===outlet)){
        select.value=outlet;
        close();
        renderDashboard();
      }
    }
  });
  document.addEventListener('keydown',onKey);
  document.body.appendChild(modal);
}

function renderDashboard(){
  const audits=filterAudits(), actions=recentActions(), m=masterSummary();
  const bad=audits.filter(a=>Number(a.score)<=2).length;
  const high=audits.filter(a=>a.risk_level==='HIGH'||Number(a.score)<=2).length;
  const overdue=actions.filter(a=>actionSla(a)==='OVERDUE').length;
  const open=actions.filter(a=>a.status!=='DONE').length;
  const outletsCovered=new Set(audits.map(a=>norm(a.outlet)).filter(Boolean)).size;

  const kpis=[
    ['Audit '+getRangeDays()+'H',audits.length,'volume'],
    ['Avg Score',audits.length?avg(audits).toFixed(2):'—','score'],
    ['High Risk',high,'risk'],
    ['Open Action',open,'action'],
    ['Outlet Audited',outletsCovered,'coverage'],
    ['Master SOP',`${m.actual}/${m.target}`,'master']
  ];
  $('kpis').innerHTML=kpis.map(([label,val,tag])=>`<div class="kpi"><div class="kpi-tag">${esc(tag)}</div><div class="v">${esc(val)}</div><div class="l">${esc(label)}</div></div>`).join('');

  const overall=clamp(audits.length?avg(audits)/5*100:0,0,100);
  $('dashboardProgress').innerHTML=`<div class="progress-value">${audits.length?overall.toFixed(0):'0'}%</div><div class="progress-sub">${audits.length?'Performance audit '+getRangeDays()+' hari':'Belum ada audit pada periode ini'}</div><div class="bar big"><span style="width:${overall}%"></span></div><div class="progress-meta"><span>Avg score <strong>${audits.length?avg(audits).toFixed(2):'—'}</strong></span><span>${bad} audit score ≤2</span></div>`;

  const mp=clamp(m.percent,0,100);
  $('masterProgress').innerHTML=`<div class="progress-value">${m.percent.toFixed(1)}%</div><div class="progress-sub">${m.actual} indikator tersimpan dari ${m.target} target master</div><div class="bar big"><span style="width:${mp}%"></span></div><div class="progress-meta"><span>${m.complete} SOP lengkap</span><span>${m.notStarted} SOP belum mulai</span></div>`;

  const outlets=state.outlets.map(o=>{
    const rows=audits.filter(a=>norm(a.outlet)===norm(o.name));
    return {name:o.name,rows,avg:avg(rows),bad:rows.filter(a=>Number(a.score)<=2).length,high:rows.filter(a=>a.risk_level==='HIGH'||Number(a.score)<=2).length,actions:actions.filter(a=>norm(a.outlet)===norm(o.name)).filter(a=>a.status!=='DONE').length};
  }).filter(o=>o.rows.length>0).sort((a,b)=>(b.high-a.high)|| (a.avg-b.avg));
  $('outletTable').innerHTML=outlets.map(o=>`<div class="row-card clickable" data-outlet="${esc(o.name)}"><div class="row-main"><div><div class="row-title">${esc(o.name)}</div><div class="row-sub">${o.rows.length} audit · ${o.actions} action terbuka</div></div>${o.high?statusBadge('HIGH'):o.avg>=4?statusBadge('GOOD'):statusBadge('MEDIUM')}</div><div class="mini-metrics"><span class="mini">Avg ${o.avg.toFixed(2)}</span><span class="mini">Bad ${o.bad}</span><span class="mini">Risk ${o.high}</span></div><div class="bar"><span style="width:${clamp(o.avg/5*100,0,100)}%"></span></div></div>`).join('')||'<div class="empty">Belum ada audit untuk periode ini.</div>';
  document.querySelectorAll('[data-outlet]').forEach(el=>el.addEventListener('click',()=>{if($('dashboardOutlet')){$('dashboardOutlet').value=el.dataset.outlet;renderDashboard();}}));

  renderPriorityGap(audits);
  renderSopImplementationDashboard();

  $('actionRequired').innerHTML = state.actions.filter(a=>a.status!=='DONE').sort((a,b)=>actionSla(a)==='OVERDUE'?-1:1).slice(0,8).map(a=>`<div class="row-card"><div class="row-main"><div><div class="row-title">${esc(a.outlet)} · ${esc(a.crew)}</div><div class="row-sub">${esc(a.sop_code||'—')} · ${esc(a.finding)}</div></div>${statusBadge(actionSla(a))}</div><div class="mini-metrics"><span class="mini">Priority ${esc(a.priority||'—')}</span><span class="mini">PIC ${esc(a.pic||'—')}</span><span class="mini">Due ${esc(a.due_date||'—')}</span></div></div>`).join('')||'<div class="empty">Tidak ada coaching action terbuka.</div>';

  $('lastRefresh').textContent=state.lastSync?`Sync ${state.lastSync.toLocaleTimeString('id-ID',{hour:'2-digit',minute:'2-digit'})}`:'Mode lokal';
}

function openSop(code){
  state.selectedSop=code;
  const s=state.sops.find(x=>x.code===code);
  if(!s) return;
  const p=state.sopProgress.find(x=>x.sop_code===code) || {target:Number(s.indicator_count||0),aktual:state.indicators.filter(i=>i.sop_code===code).length};
  const indicators=state.indicators.filter(i=>i.sop_code===code);
  $('sopDetail').innerHTML=`<div class="detail-head"><div><div class="section-kicker">SOP DETAIL</div><h2>${esc(s.title)}</h2><div class="detail-code">${esc(s.code)} · ${esc(s.category||'')}</div></div>${statusBadge(p.status||'PROSES')}</div><div class="detail-kpis"><div><strong>${p.aktual}</strong><span>Actual</span></div><div><strong>${p.target}</strong><span>Target</span></div><div><strong>${Math.max(Number(p.target)-Number(p.aktual),0)}</strong><span>Gap</span></div><div><strong>${Number(p.completion_percentage??(p.target?p.aktual/p.target*100:0)).toFixed(1)}%</strong><span>Progress</span></div></div><div class="bar big"><span style="width:${clamp(Number(p.completion_percentage??0),0,100)}%"></span></div><div class="indicator-list">${indicators.map((i,idx)=>`<div class="indicator-item"><span class="indicator-no">${idx+1}</span><span>${esc(i.indicator)}</span>${i.priority==='HIGH'?statusBadge('HIGH'):''}</div>`).join('')||'<div class="empty">Belum ada indikator master untuk SOP ini.</div>'}</div><div class="detail-actions"><button class="primary-btn" type="button" data-go-audit="${esc(s.code)}">Mulai audit SOP ini</button></div>`;
  document.querySelector('[data-go-audit]')?.addEventListener('click',()=>{
    $('sop').value=code; updateIndicators(code); switchTab('audit');
  });
  document.querySelectorAll('.sop-row').forEach(x=>x.classList.toggle('selected',x.dataset.sop===code));
}

function renderSopControl(){
  const filter=norm($('sopSearch')?.value||'');
  const rows=state.sopProgress.filter(s=>!filter||norm(s.sop_code).includes(filter)||norm(s.sop_title).includes(filter));
  $('sopControlList').innerHTML=rows.map(s=>`<div class="sop-row ${s.sop_code===state.selectedSop?'selected':''}" data-sop="${esc(s.sop_code)}"><div class="row-main"><div><div class="row-title">${esc(s.sop_code)}</div><div class="row-sub">${esc(s.sop_title)}</div></div>${statusBadge(s.status)}</div><div class="mini-metrics"><span class="mini">${s.aktual}/${s.target}</span><span class="mini">Gap ${s.selisih}</span><span class="mini">${Number(s.completion_percentage||0).toFixed(1)}%</span></div></div>`).join('')||'<div class="empty">SOP tidak ditemukan.</div>';
  document.querySelectorAll('#sopControlList .sop-row').forEach(el=>el.addEventListener('click',()=>openSop(el.dataset.sop)));
  openSop(state.selectedSop || rows[0]?.sop_code || state.sops[0]?.code);
}

async function showAuditDetail(a){
  const old=document.getElementById('auditDetailModal');
  if(old){
    old.__auditClose?.();
    old.remove();
  }

  const modal=document.createElement('div');
  modal.id='auditDetailModal';
  modal.style.cssText=`
    position:fixed;
    inset:0;
    z-index:99999;
    background:rgba(15,23,42,.68);
    display:flex;
    align-items:center;
    justify-content:center;
    padding:12px;
    overflow:auto;
    backdrop-filter:blur(3px);
  `;

  const cards=items=>items
    .filter(([k,v])=>v!==null && v!==undefined && String(v).trim()!=='')
    .map(([k,v])=>`
      <div style="
        background:#f8fafc;
        border:1px solid #eaecf0;
        border-radius:11px;
        padding:12px;
        min-width:0;
      ">
        <div style="font-size:11px;color:#667085;font-weight:700;margin-bottom:5px">
          ${esc(k)}
        </div>
        <div style="font-size:14px;color:#101828;font-weight:650;white-space:pre-wrap;overflow-wrap:anywhere">
          ${esc(v)}
        </div>
      </div>
    `).join('');

  const section=(title,items)=>{
    const content=cards(items);
    return content ? `
      <section style="margin-top:20px">
        <h3 style="font-size:14px;margin:0 0 10px;color:#694d35">
          ${title}
        </h3>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,180px),1fr));gap:9px">
          ${content}
        </div>
      </section>
    ` : '';
  };

  const evidenceValues = Array.isArray(a.evidence_urls) && a.evidence_urls.length
    ? a.evidence_urls.filter(url=>typeof url==='string' && url.trim())
    : (a.evidence_url ? [a.evidence_url] : []);
  // Signed URLs dibuat hanya setelah row audit yang mengaitkan path dengan
  // outlet/role dapat dibaca oleh user melalui RLS public.audits.
  const evidenceUrls = (await Promise.all(evidenceValues.map(evidenceDisplayUrl))).filter(Boolean);
  const failedEvidenceCount = Math.max(0,evidenceValues.length-evidenceUrls.length);
  const photo = evidenceUrls.length ? `
    <div style="margin-bottom:20px">
      <div style="font-size:13px;font-weight:800;margin-bottom:9px">
        FOTO BUKTI LAPANGAN · ${evidenceUrls.length} FOTO
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,150px),1fr));gap:10px">
        ${evidenceUrls.map((url,idx)=>`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer" aria-label="Buka foto evidence ${idx+1}">
          <img src="${esc(url)}" alt="Foto bukti audit ${idx+1}" loading="lazy" style="display:block;width:100%;height:150px;object-fit:cover;background:#f2f4f7;border:1px solid #eaecf0;border-radius:12px">
        </a>`).join('')}
      </div>
      <div style="font-size:11px;color:#667085;margin-top:6px">Ketuk foto untuk melihat ukuran penuh. Signed URL berlaku 5 menit.</div>
      ${failedEvidenceCount?`<div style="font-size:12px;color:#93370d;margin-top:8px">${failedEvidenceCount} foto tidak dapat diakses karena signed URL gagal dibuat.</div>`:''}
    </div>
  ` : evidenceValues.length ? `
    <div style="
      padding:18px;
      background:#fffaeb;
      border:1px solid #fedf89;
      border-radius:12px;
      color:#93370d;
      margin-bottom:18px;
      text-align:center;
    ">
      Foto evidence tercatat, tetapi signed URL tidak berhasil dibuat. Periksa izin Storage dan akses audit ini.
    </div>
  ` : `
    <div style="
      padding:18px;
      background:#f8fafc;
      border:1px dashed #d0d5dd;
      border-radius:12px;
      color:#667085;
      margin-bottom:18px;
      text-align:center;
    ">
      Belum ada foto bukti untuk audit ini.
    </div>
  `;

  modal.innerHTML=`
    <div style="
      background:#fff;
      color:#101828;
      width:100%;
      max-width:760px;
      max-height:94vh;
      overflow:auto;
      border-radius:17px;
      padding:clamp(15px,3vw,24px);
      box-shadow:0 20px 60px rgba(0,0,0,.25);
    ">

      <div style="
        position:sticky;
        top:-1px;
        z-index:5;
        background:rgba(255,255,255,.97);
        display:flex;
        align-items:center;
        justify-content:space-between;
        gap:12px;
        padding:5px 0 14px;
        border-bottom:1px solid #eaecf0;
        margin-bottom:18px;
      ">
        <div>
          <div style="font-size:11px;color:#98734f;font-weight:800;letter-spacing:1px">
            PROLOG KOPI · FIELD AUDIT
          </div>
          <h2 style="font-size:20px;margin:4px 0 0">
            Detail Audit
          </h2>
        </div>
        <button id="closeAuditDetail" type="button" style="
          border:0;
          background:#111827;
          color:#fff;
          padding:11px 16px;
          border-radius:9px;
          font-weight:800;
          cursor:pointer;
        ">Tutup ✕</button>
      </div>

      <div style="font-size:17px;font-weight:800;margin-bottom:5px">
        ${esc(a.outlet||'—')} · ${esc(a.crew||'—')}
      </div>

      <div style="display:flex;gap:7px;flex-wrap:wrap;margin:12px 0 18px">
        <span style="background:#f2f4f7;padding:6px 10px;border-radius:20px;font-size:12px">
          Nilai: <b>${esc(a.score??'—')}</b>
        </span>
        <span style="background:#f2f4f7;padding:6px 10px;border-radius:20px;font-size:12px">
          Status: <b>${esc(a.status||'—')}</b>
        </span>
        <span style="background:#f2f4f7;padding:6px 10px;border-radius:20px;font-size:12px">
          Risk: <b>${esc(a.risk_level||'—')}</b>
        </span>
      </div>

      ${photo}

      ${section('01 · IDENTITAS AUDIT',[
        ['Tanggal',a.audit_date],
        ['Jam',a.audit_time],
        ['Outlet',a.outlet],
        ['Crew',a.crew],
        ['Jabatan',a.position],
        ['Shift',a.shift],
        ['Auditor',a.auditor]
      ])}

      ${section('02 · HASIL PENILAIAN',[
        ['SOP',a.sop_code],
        ['Indikator',a.indicator],
        ['Nilai Audit',a.score],
        ['Status',a.status],
        ['Risk Level',a.risk_level],
        ['Diagnosis',a.diagnosis],
        ['Tipe Diagnosis',a.diagnosis_type],
        ['Rekomendasi',a.recommendation]
      ])}

      ${section('03 · TEMUAN DAN ANALISIS',[
        ['Temuan Lapangan',a.finding],
        ['Root Cause',a.root_cause],
        ['Detail Root Cause',a.root_cause_detail],
        ['Recurring Issue',a.recurring_issue?'Ya':'Tidak'],
        ['Early Warning',a.early_warning]
      ])}

      ${section('04 · TINDAK LANJUT',[
        ['Action / Coaching',a.action],
        ['PIC Action',a.pic_action],
        ['Due Date',a.due_date],
        ['Follow-up',a.follow_up],
        ['Priority',a.priority],
        ['Review Status',a.review_status]
      ])}

      <div style="
        border-top:1px solid #eaecf0;
        margin-top:22px;
        padding-top:14px;
        font-size:11px;
        color:#667085;
        text-align:center;
      ">
        PROLOG KOPI · FIELD AUDIT OPERATIONAL CONTROL
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  const close=()=>{
    document.removeEventListener('keydown',onKey);
    modal.remove();
  };

  const onKey=e=>{
    if(e.key==='Escape') close();
  };

  modal.__auditClose=close;

  modal.addEventListener('click',e=>{
    if(e.target===modal || e.target.closest('#closeAuditDetail')){
      close();
    }
  });

  document.addEventListener('keydown',onKey);
}


async function showAuditSessionDetail(rows){
  rows=Array.isArray(rows)?rows.filter(Boolean):[rows].filter(Boolean);
  if(!rows.length)return;
  const first=rows[0];
  const blocks=await Promise.all(rows.map(async(a,i)=>{
    const paths=Array.isArray(a.evidence_urls)&&a.evidence_urls.length?a.evidence_urls.filter(x=>typeof x==='string'&&x.trim()):(a.evidence_url?[a.evidence_url]:[]);
    const urls=(await Promise.all(paths.map(evidenceDisplayUrl))).filter(Boolean);
    const photos=urls.length?`<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">${urls.map((u,j)=>`<a href="${esc(u)}" target="_blank" rel="noopener noreferrer"><img src="${esc(u)}" alt="Bukti ${i+1}-${j+1}" loading="lazy" style="width:112px;height:100px;object-fit:cover;border-radius:9px;border:1px solid #eaecf0"></a>`).join('')}</div>`:paths.length?'<div style="color:#93370d;font-size:12px;margin-top:8px">Foto tercatat tetapi tidak bisa diakses.</div>':'';
    const fields=[
      ['Nilai',a.score],['Status',a.status],['Risk',a.risk_level],['Diagnosis',a.diagnosis],
      ['Tipe Diagnosis',a.diagnosis_type],['Rekomendasi',a.recommendation],['Temuan',a.finding],
      ['Root Cause',a.root_cause],['Detail Root Cause',a.root_cause_detail],
      ['Recurring Issue',a.recurring_issue?'Ya':'Tidak'],['Early Warning',a.early_warning],
      ['Action / Coaching',a.action],['PIC Action',a.pic_action],['Due Date',a.due_date],
      ['Follow-up',a.follow_up],['Priority',a.priority],['Review Status',a.review_status]
    ].filter(([k,v])=>v!==null&&v!==undefined&&String(v).trim()!=='')
     .map(([k,v])=>`<div style="background:#f8fafc;border:1px solid #eaecf0;border-radius:9px;padding:9px;min-width:0"><div style="font-size:10px;color:#667085;font-weight:800;margin-bottom:4px">${esc(k)}</div><div style="font-size:12px;color:#101828;white-space:pre-wrap;overflow-wrap:anywhere">${esc(v)}</div></div>`).join('');
    return `<section style="border:1px solid #e4e7ec;border-radius:12px;padding:13px;margin-top:12px">
      <div style="font-size:10px;color:#98734f;font-weight:800">INDIKATOR ${i+1} · ${esc(a.sop_code||'—')}</div>
      <div style="font-size:14px;font-weight:800;margin:4px 0 9px">${esc(a.indicator||'Indikator tidak tersedia')}</div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,145px),1fr));gap:7px">${fields}</div>${photos}
    </section>`;
  }));
  const parentSession=state.auditSessions.find(s=>String(s.id)===String(first.audit_group_id))||null;
  const mainFields=parentSession?[
    ['Temuan utama',parentSession.main_finding],['Root cause utama',parentSession.main_root_cause],
    ['Detail root cause',parentSession.main_root_cause_detail],['Diagnosis utama',parentSession.main_diagnosis_type],
    ['Tindakan utama',parentSession.main_action],['PIC utama',parentSession.main_pic],
    ['Due date utama',parentSession.main_due_date],['Follow-up utama',parentSession.main_follow_up],
    ['Prioritas sesi',parentSession.priority]
  ].filter(([k,v])=>v!==null&&v!==undefined&&String(v).trim()!=='')
   .map(([k,v])=>`<div style="background:#f8fafc;border:1px solid #eaecf0;border-radius:9px;padding:9px"><div style="font-size:10px;color:#667085;font-weight:800">${esc(k)}</div><div style="font-size:12px;font-weight:650;margin-top:4px;white-space:pre-wrap">${esc(v)}</div></div>`).join(''):'';
  const modal=document.createElement('div');
  modal.id='auditSessionDetailModal';
  modal.style.cssText='position:fixed;inset:0;z-index:99999;background:rgba(15,23,42,.68);display:flex;align-items:center;justify-content:center;padding:10px;overflow:auto';
  modal.innerHTML=`<div style="background:#fff;color:#101828;width:100%;max-width:820px;max-height:94vh;overflow:auto;border-radius:16px;padding:16px;box-shadow:0 20px 60px rgba(0,0,0,.25)">
    <div style="position:sticky;top:-1px;background:rgba(255,255,255,.97);display:flex;align-items:center;justify-content:space-between;padding:5px 0 12px;border-bottom:1px solid #eaecf0">
      <div><div style="font-size:10px;color:#98734f;font-weight:800;letter-spacing:1px">PROLOG KOPI · FIELD AUDIT</div><h2 style="font-size:19px;margin:4px 0 0">Detail Sesi Audit</h2></div>
      <button type="button" data-close-session style="border:0;background:#111827;color:#fff;padding:10px 13px;border-radius:9px;font-weight:800">Tutup ✕</button>
    </div>
    <div style="font-size:16px;font-weight:850;margin-top:14px">${esc(first.outlet||'—')} · ${esc(first.crew||'—')}</div>
    <div style="font-size:12px;color:#667085;margin-top:4px">${esc(first.sop_code||'—')} · ${rows.length} indikator</div>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,145px),1fr));gap:7px;margin-top:12px">
      ${[['Tanggal',first.audit_date],['Jam',first.audit_time],['Jabatan',first.position],['Shift',first.shift],['Auditor',first.auditor]].filter(([k,v])=>v!==null&&v!==undefined&&String(v).trim()!=='').map(([k,v])=>`<div style="background:#f8fafc;border:1px solid #eaecf0;border-radius:9px;padding:9px"><div style="font-size:10px;color:#667085;font-weight:800">${k}</div><div style="font-size:12px;font-weight:650;margin-top:4px">${esc(v)}</div></div>`).join('')}
    </div>
    ${mainFields?`<h3 style="font-size:13px;color:#694d35;margin:18px 0 8px">TEMUAN & TINDAKAN UTAMA SESI</h3><div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,145px),1fr));gap:7px">${mainFields}</div>`:''}
    <h3 style="font-size:13px;color:#694d35;margin:18px 0 8px">RINCIAN SETIAP INDIKATOR</h3>${blocks.join('')}
    <div style="border-top:1px solid #eaecf0;margin-top:18px;padding-top:12px;font-size:10px;color:#667085;text-align:center">PROLOG KOPI · FIELD AUDIT OPERATIONAL CONTROL</div>
  </div>`;
  document.body.appendChild(modal);
  const close=()=>{document.removeEventListener('keydown',onKey);modal.remove();};
  const onKey=e=>{if(e.key==='Escape')close();};
  modal.addEventListener('click',e=>{if(e.target===modal||e.target.closest('[data-close-session]'))close();});
  document.addEventListener('keydown',onKey);
}

function renderAuditHistory(){
  const map=new Map();
  state.audits.forEach((a,i)=>{
    const id=String(a.audit_group_id||'').trim();
    const key=id?`group:${id}`:`legacy:${a.id??i}`;
    if(!map.has(key))map.set(key,{key,rows:[],legacy:!id});
    map.get(key).rows.push(a);
  });
  const sessions=[...map.values()].map(s=>{
    const first=s.rows[0];
    const scores=s.rows.map(a=>a.score).filter(v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v))).map(Number);
    const average=scores.length?scores.reduce((x,y)=>x+y,0)/scores.length:null;
    const risks=s.rows.map(a=>String(a.risk_level||'').toUpperCase());
    const risk=risks.includes('HIGH')?'HIGH':risks.includes('MEDIUM')?'MEDIUM':risks.includes('LOW')?'LOW':'—';
    const timestamp=Date.parse(`${first.audit_date||'1970-01-01'}T${first.audit_time||'00:00:00'}`)||Date.parse(first.created_at||'')||0;
    return {...s,first,average,risk,timestamp};
  }).sort((a,b)=>b.timestamp-a.timestamp);
  $('auditHistory').innerHTML=sessions.map(s=>{
    const a=s.first,n=s.rows.length;
    return `<div class="row-card" data-audit-session="${esc(s.key)}" style="cursor:pointer">
      <div class="row-main"><div><div class="row-title">${esc(a.outlet||'—')} · ${esc(a.crew||'—')}</div><div class="row-sub">${esc(a.sop_code||'—')} · ${n} indikator${s.legacy?' · Data lama':''}</div></div>
      ${s.average===null?'<span class="mini">Nilai —</span>':scoreBadge(s.average)}</div>
      <div class="mini-metrics"><span class="mini">${esc(a.audit_date||'—')}</span><span class="mini">${esc(a.audit_time||'Jam tidak tercatat')}</span><span class="mini">Risk ${esc(s.risk)}</span><span class="mini">Lihat ${n} indikator ↗</span></div>
    </div>`;
  }).join('')||'<div class="empty">Belum ada audit.</div>';
  $('auditHistory').querySelectorAll('[data-audit-session]').forEach(el=>el.addEventListener('click',()=>{
    const session=sessions.find(s=>s.key===el.dataset.auditSession);
    if(session)showAuditSessionDetail(session.rows);
  }));
}


function renderCoaching(){
  const rows = [...state.actions].sort(
    (a,b) => (dateKey(a.due_date)||0) - (dateKey(b.due_date)||0)
  );

  $('coachingTable').innerHTML = rows.slice(0,60).map(a => {
    const sla = actionSla(a);

    return `<div class="row-card">
      <div class="row-main">
        <div>
          <div class="row-title">${esc(a.crew)} · ${esc(a.outlet)}</div>
          <div class="row-sub">${esc(a.sop_code||'—')} · ${esc(a.finding)}</div>
        </div>
        ${statusBadge(sla)}
      </div>
      <div class="mini-metrics">
        <span class="mini">Prioritas ${esc(a.priority||'—')}</span>
        <span class="mini">PIC ${esc(a.pic||'—')}</span>
        <span class="mini">Due
          <input type="date" class="action-due-edit" data-id="${esc(a.id)}" value="${esc(String(a.due_date||'').slice(0,10))}" aria-label="Edit due date" />
          <button type="button" class="action-due-save" data-id="${esc(a.id)}">Simpan tanggal</button>
        </span>
        <span class="mini">Status
          <select class="action-status" data-id="${esc(a.id)}">
            <option value="OPEN" ${a.status==='OPEN'?'selected':''}>OPEN</option>
            <option value="ON PROGRESS" ${a.status==='ON PROGRESS'?'selected':''}>ON PROGRESS</option>
            <option value="DONE" ${a.status==='DONE'?'selected':''}>DONE</option>
          </select>
        </span>
      </div>
    </div>`;
  }).join('') || '<div class="empty">Belum ada coaching action.</div>';
}


$('coachingTable').addEventListener('click', async e => {
  const btn = e.target.closest('.action-due-save');
  if (!btn) return;
  const item = state.actions.find(a => String(a.id) === btn.dataset.id);
  const input = $('coachingTable').querySelector(`.action-due-edit[data-id="${btn.dataset.id}"]`);
  if (!item || !input || !input.value) { showToast('Pilih Due Date terlebih dahulu'); return; }
  if (!db || !onlineMode) { showToast('Koneksi Supabase belum aktif'); return; }
  btn.disabled = true;
  try {
    const { data, error } = await db.from('coaching_actions').update({ due_date: input.value }).eq('id', item.id).select().single();
    if (error) throw error;
    Object.assign(item, data);
    showToast('Due Date berhasil diperbarui');
    renderAll();
  } catch (err) {
    console.error(err);
    showToast('Gagal mengubah Due Date: ' + (err?.message || 'error'));
    renderAll();
  } finally { btn.disabled = false; }
});

function isActiveOutlet(outlet){
  const status = norm(outlet?.status || 'ACTIVE');
  return status === 'active' || status === 'aktif' || status === '';
}
function isActiveCrewStatus(status){
  const s = norm(status);
  return s === 'aktif' || s === 'active' || s === 'aktif aktif' || s === '1';
}
function currentAssignmentFor(crewId){
  return state.crews.find(c => String(c.crew_id) === String(crewId)) || null;
}
function nextCrewId(){
  const ids = [...state.crewMasters, ...state.crews]
    .map(c => String(c.crew_id || '').match(/^CR-(\d+)$/i))
    .filter(Boolean).map(m => Number(m[1]));
  return `CR-${String(Math.max(0, ...ids) + 1).padStart(3, '0')}`;
}
function resetOutletMasterForm(){
  const form = $('outletMasterForm');
  if(!form) return;
  form.reset();
  $('masterOutletOriginalName').value = '';
  $('masterOutletName').disabled = false;
  $('outletFormTitle').textContent = 'Tambah Outlet';
  $('outletSaveBtn').textContent = 'Simpan Outlet';
  $('outletCancelBtn').hidden = true;
}
function startOutletEdit(name){
  const outlet = state.outlets.find(o => String(o.name) === String(name));
  if(!outlet) return;
  $('masterOutletOriginalName').value = outlet.name;
  $('masterOutletName').value = outlet.name;
  $('masterOutletName').disabled = true; // Nama adalah referensi di audit/penempatan; jangan rename melalui form ini.
  $('masterOutletAddress').value = outlet.address || '';
  $('masterOutletPhoto').value = outlet.photo_path || '';
  $('masterOutletLatitude').value = outlet.latitude ?? '';
  $('masterOutletLongitude').value = outlet.longitude ?? '';
  $('masterOutletNotes').value = outlet.notes || '';
  $('outletFormTitle').textContent = `Edit Outlet · ${outlet.name}`;
  $('outletSaveBtn').textContent = 'Simpan Perubahan';
  $('outletCancelBtn').hidden = false;
  $('outletMasterForm').scrollIntoView({behavior:'smooth', block:'start'});
}
function renderMasterOutlets(){
  const list = $('masterOutletList');
  if(!list) return;
  const q = norm($('masterOutletSearch')?.value || '');
  const rows = state.outlets.filter(o => !q || [o.name,o.address,o.notes,o.status].some(v=>norm(v).includes(q)))
    .sort((a,b)=>String(a.name||'').localeCompare(String(b.name||'')));
  list.innerHTML = rows.map(o => {
  const active = isActiveOutlet(o);
  const photoPath = String(o.photo_path || '').trim();
  const photoUrl = /^https?:\/\//i.test(photoPath)
  ? photoPath
  : (photoPath ? db.storage.from('outlet-photos').getPublicUrl(photoPath).data.publicUrl : '');

  const photo = photoUrl
  ? `<img class="master-outlet-photo" src="${esc(photoUrl)}" alt="Foto ${esc(o.name)}" loading="lazy" onerror="this.onerror=null;this.replaceWith(Object.assign(document.createElement('div'),{className:'master-outlet-photo master-no-photo',textContent:'PK'}))">`
  : `<div class="master-outlet-photo master-no-photo">PK</div>`;
    return `<article class="master-row">
      <div class="master-row-main">${photo}<div class="master-row-copy"><div class="master-row-title">${esc(o.name)}</div>
      <div class="master-row-sub">${esc(o.address||'Alamat belum diisi')}</div>
      <div class="master-row-sub">${o.latitude!=null && o.longitude!=null ? `Koordinat: ${esc(o.latitude)}, ${esc(o.longitude)} · ` : ''}${esc(o.notes||'')}</div>
      <div class="master-row-meta">${statusBadge(active?'ACTIVE':'INACTIVE')}</div></div></div>
      <div class="master-row-actions"><button type="button" class="ghost-btn" data-outlet-edit="${esc(o.name)}">Edit</button>
      <button type="button" class="${active?'danger-btn':'primary-btn'} small-btn" data-outlet-toggle="${esc(o.name)}">${active?'Nonaktifkan':'Aktifkan'}</button></div>
    </article>`;
  }).join('') || '<div class="empty">Outlet tidak ditemukan.</div>';
}
function crewMasterRows(){
  const assignmentMap = new Map(state.crews.map(c => [String(c.crew_id), c]));
  const masters = state.crewMasters.length ? state.crewMasters : state.crews;
  return masters.map(m => {
    const assignment = assignmentMap.get(String(m.crew_id)) || null;
    const status = m.status || m.master_status || '';
    const hasAssignment = Boolean(assignment);
    const active = hasAssignment || isActiveCrewStatus(status);
    return {
      ...m,
      crew_id:m.crew_id,
      name:m.name || assignment?.name || '',
      status,
      active,
      hasAssignment,
      outlet:assignment?.outlet || m.outlet || '',
      position:assignment?.assignment_position || assignment?.master_position || m.position || 'Staff',
      start_date:assignment?.start_date || ''
    };
  }).sort((a,b)=>String(a.name||'').localeCompare(String(b.name||'')));
}
function renderMasterCrews(){
  const list = $('masterCrewList');
  if(!list) return;
  const q = norm($('masterCrewSearch')?.value || '');
  const filter = $('masterCrewStatusFilter')?.value || 'ALL';
  const rows = crewMasterRows().filter(c => {
    const matchText = !q || [c.crew_id,c.name,c.outlet,c.position,c.status].some(v=>norm(v).includes(q));
    const matchStatus = filter === 'ALL' || (filter === 'ACTIVE' ? c.active : !c.active);
    return matchText && matchStatus;
  });
  const sourceWarning = state.crewMasterError
    ? `<div class="master-notice warning">Tabel master crew tidak dapat dibaca langsung: ${esc(state.crewMasterError)}. Daftar ini hanya menampilkan crew yang bisa dibaca aplikasi.</div>` : '';
  list.innerHTML = sourceWarning + rows.map(c => {
    const statusText = c.hasAssignment ? 'AKTIF' : c.active ? 'AKTIF · BELUM ADA PENEMPATAN' : 'NONAKTIF';
    const status = c.hasAssignment ? statusBadge('ACTIVE') : c.active ? statusBadge('MONITOR') : statusBadge('INACTIVE');
    let actions = `<button type="button" class="ghost-btn" data-crew-edit="${esc(c.crew_id)}">Edit Nama</button>
      <button type="button" class="ghost-btn" data-crew-history="${esc(c.crew_id)}">Riwayat Penempatan</button>`;
    if(c.hasAssignment){
      actions += ` <button type="button" class="ghost-btn" data-crew-roll="${esc(c.crew_id)}">Pindah Outlet</button>
        <button type="button" class="danger-btn small-btn" data-crew-deactivate="${esc(c.crew_id)}">Nonaktifkan</button>`;
    } else if(c.active){
      actions += ` <button type="button" class="primary-btn small-btn" data-crew-assign="${esc(c.crew_id)}">Tempatkan Outlet</button>`;
    } else {
      actions += ` <button type="button" class="primary-btn small-btn" data-crew-reactivate="${esc(c.crew_id)}">Aktifkan</button>`;
    }
    return `<article class="master-row"><div class="master-row-copy"><div class="master-row-title">${esc(c.name)} <span class="master-id">${esc(c.crew_id)}</span></div>
      <div class="master-row-sub">${esc(c.outlet||'Belum ada outlet')} · ${esc(c.position||'Staff')}</div>
      <div class="master-row-meta">${status}<span class="master-status-text">${esc(statusText)}</span></div></div>
      <div class="master-row-actions">${actions}</div>
      <div class="crew-history-panel" data-crew-history-panel="${esc(c.crew_id)}" hidden style="grid-column:1/-1;margin-top:12px;padding:14px;border:1px solid #e4e7ec;border-radius:12px;background:#f9fafb"></div>
      </article>`;
  }).join('') || '<div class="empty">Crew tidak ditemukan untuk filter ini.</div>';

  const activeCrew = crewMasterRows().filter(c=>c.active);
  const current = activeCrew.filter(c=>c.hasAssignment);
  const inactive = crewMasterRows().filter(c=>!c.active);
  const moveSelect = $('crewMoveCrew');
  const reactivateSelect = $('crewReactivateCrew');
  const oldMove = moveSelect?.value || '';
  const oldReactivate = reactivateSelect?.value || '';
  setSelectOptions(moveSelect, activeCrew, c=>c.crew_id, c=>`${c.name} · ${c.outlet||'Belum ada penempatan'}`, 'Pilih crew aktif');
  setSelectOptions(reactivateSelect, inactive, c=>c.crew_id, c=>`${c.name} · ${c.crew_id}`, 'Pilih crew nonaktif');
  if(moveSelect && current.some(c=>String(c.crew_id)===oldMove)) moveSelect.value = oldMove;
  if(reactivateSelect && inactive.some(c=>String(c.crew_id)===oldReactivate)) reactivateSelect.value = oldReactivate;
  if($('masterCrewId') && !$('masterCrewId').value) $('masterCrewId').value = nextCrewId();
  const note = $('crewListNote');
  if(note) note.textContent = `${crewMasterRows().length} crew master · ${current.length} dengan penempatan aktif · ${inactive.length} nonaktif`;
}
function renderMasterData(){
  renderMasterOutlets();
  renderMasterCrews();
}
async function refreshMasterData(){
  if(!db || !onlineMode) throw new Error('Koneksi Supabase belum aktif. Login dulu sebelum mengubah Master Data.');
  let outletsQuery = db.from('outlets').select('*');
  if(!isManagementRole()){
    const allowedOutlets = Array.from(currentUserOutletNames);
    outletsQuery = allowedOutlets.length
      ? outletsQuery.in('name', allowedOutlets)
      : outletsQuery.eq('name', '__NO_ASSIGNED_OUTLET__');
  }
  const [outletsResult, assignmentsResult, mastersResult] = await Promise.all([
    outletsQuery.order('name'),
    db.from('current_crew_assignments').select('*').order('crew_id'),
    db.from('crews').select('*').order('crew_id')
  ]);
  if(outletsResult.error) throw new Error('Membaca outlet: ' + outletsResult.error.message);
  if(assignmentsResult.error) throw new Error('Membaca penempatan crew: ' + assignmentsResult.error.message);
  state.outlets = scopeOutletsForCurrentUser(outletsResult.data || []);
  state.crews = assignmentsResult.data || [];
  state.crewMasterError = mastersResult.error?.message || '';
  state.crewMasters = mastersResult.data || [];
  if(!state.crewMasters.length && state.crews.length){
    if(!state.crewMasterError) state.crewMasterError = 'Tabel crews tidak mengembalikan baris master; daftar aktif diturunkan dari current_crew_assignments.';
    state.crewMasters = state.crews.map(c=>({crew_id:c.crew_id,name:c.name,position:c.master_position||c.assignment_position||c.position||'Staff',status:c.master_status||'Aktif'}));
  }
  initLookups();
  renderMasterData();
  renderAll();
}
async function runCrewRpc(functionName, args, successText){
  if(!db || !onlineMode) throw new Error('Koneksi Supabase belum aktif. Login dulu.');
  const {data,error} = await db.rpc(functionName,args);
  if(error) throw error;
  if(data && typeof data === 'object' && data.success === false){
    throw new Error(data.message || data.error || 'Operasi crew ditolak oleh database.');
  }
  await refreshMasterData();
  showToast(successText || data?.message || 'Data crew berhasil diperbarui.');
}
function resetCrewEditForm(){
  $('crewEditForm')?.reset();
  if($('crewEditCard')) $('crewEditCard').hidden = true;
}
function startCrewEdit(crewId){
  const crew = state.crewMasters.find(c=>String(c.crew_id)===String(crewId)) || crewMasterRows().find(c=>String(c.crew_id)===String(crewId));
  if(!crew) return;
  $('crewEditId').value = crew.crew_id;
  $('crewEditName').value = crew.name || '';
  $('crewEditCard').hidden = false;
  $('crewEditCard').scrollIntoView({behavior:'smooth',block:'start'});
}
function setMasterView(view){
  const showOutlets = view === 'outlets';
  $('masterOutletPanel').hidden = !showOutlets;
  $('masterCrewPanel').hidden = showOutlets;
  document.querySelectorAll('.master-view-btn').forEach(b=>b.classList.toggle('active',b.dataset.masterView===view));
  if(!showOutlets) renderMasterCrews(); else renderMasterOutlets();
}

// ================= CREW PERFORMANCE =================
let selectedPerformanceCrew = '';

function performanceAuditDate(a){
  const value = a.audit_date || a.created_at || '';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? 0 : parsed.getTime();
}
function performanceAuditLabel(a){
  const date = a.audit_date || (a.created_at ? String(a.created_at).slice(0,10) : '');
  const time = a.audit_time || (a.created_at ? String(a.created_at).slice(11,16) : '');
  return `${date || 'Tanggal tidak tercatat'}${time ? ` · ${time}` : ''}`;
}
function performanceFilteredAudits(name){
  const period = $('crewPerformancePeriod')?.value || 'all';
  const outlet = $('crewPerformanceOutlet')?.value || 'ALL';
  const cutoff = period === 'all' ? 0 : Date.now() - Number(period) * 86400000;
  return state.audits.filter(a => {
    if(norm(a.crew) !== norm(name)) return false;
    if(outlet !== 'ALL' && norm(a.outlet) !== norm(outlet)) return false;
    const stamp = performanceAuditDate(a);
    return !cutoff || (stamp && stamp >= cutoff);
  }).sort((a,b)=>performanceAuditDate(b)-performanceAuditDate(a));
}
function crewPerformanceData(name){
  const audits = performanceFilteredAudits(name);
  const indicatorStats = state.indicators.map((indicator, index) => {
    const records = audits.filter(a => a.sop_code === indicator.sop_code && norm(a.indicator) === norm(indicator.indicator));
    const average = avg(records);
    const good = records.filter(a => Number(a.score) >= 4).length;
    const coaching = records.filter(a => Number(a.score) <= 3).length;
    const critical = records.filter(a => Number(a.score) <= 2).length;
    return {
      id:indicator.id ?? `${indicator.sop_code}-${index}`,
      sop_code:indicator.sop_code,
      indicator:indicator.indicator,
      priority:indicator.priority,
      records,
      count:records.length,
      average,
      good,
      coaching,
      critical,
      rated:records.length > 0,
      status:!records.length ? 'BELUM DINILAI' : average >= 4 ? 'BAIK' : average <= 3 ? 'COACHING' : 'MONITOR'
    };
  });
  const sopRows = state.sops.map(sop => {
    const indicators = indicatorStats.filter(i => i.sop_code === sop.code);
    const assessed = indicators.filter(i => i.rated);
    const records = audits.filter(a => a.sop_code === sop.code);
    const goodIndicators = assessed.filter(i => i.average >= 4).length;
    const coachingIndicators = assessed.filter(i => i.average <= 3).length;
    const monitorIndicators = assessed.filter(i => i.average > 3 && i.average < 4).length;
    const target = indicators.length || Number(sop.indicator_count || 0);
    return {
      code:sop.code,
      title:sop.title,
      indicators,
      assessed:assessed.length,
      target,
      unassessed:Math.max(target-assessed.length,0),
      records,
      ratingCount:records.length,
      average:avg(records),
      goodIndicators,
      coachingIndicators,
      monitorIndicators,
      coverage:target ? assessed.length/target*100 : 0
    };
  }).filter(sop => sop.target || sop.ratingCount)
    .sort((a,b)=>a.code.localeCompare(b.code,undefined,{numeric:true}));
  const ratedIndicators = indicatorStats.filter(i=>i.rated);
  const goodIndicators = ratedIndicators.filter(i=>i.average>=4);
  const coachingIndicators = ratedIndicators.filter(i=>i.average<=3);
  const monitorIndicators = ratedIndicators.filter(i=>i.average>3&&i.average<4);
  // One grouped audit is one session. Legacy rows are grouped using the
  // conservative key validated against production data: crew + date + outlet + auditor.
  const sessionsMap = new Map();
  audits.forEach(a=>{
    const groupId=String(a.audit_group_id||'').trim();
    const key=groupId
      ? ['GROUP',a.crew_id||norm(a.crew),groupId].join('|')
      : ['LEGACY',a.crew_id||norm(a.crew),a.audit_date||'',norm(a.outlet),norm(a.auditor)].join('|');
    if(!sessionsMap.has(key))sessionsMap.set(key,[]);
    sessionsMap.get(key).push(a);
  });
  const sessions=Array.from(sessionsMap.values()).map(records=>({
    date:records[0].audit_date || (records[0].created_at?String(records[0].created_at).slice(0,10):''),
    outlet:records[0].outlet||'',
    sop_code:records[0].sop_code||'',
    score:avg(records),
    indicators:records.length,
    timestamp:Math.max(...records.map(performanceAuditDate))
  })).sort((a,b)=>a.timestamp-b.timestamp).slice(-8);
  return {
    audits,
    indicatorStats,
    sopRows,
    sessions,
    score:avg(audits),
    ratingCount:audits.length,
    ratedIndicators:ratedIndicators.length,
    totalIndicators:state.indicators.length,
    goodIndicators,
    coachingIndicators,
    monitorIndicators,
    sopAssessed:sopRows.filter(s=>s.ratingCount>0).length,
    sopTotal:state.sops.length,
    criticalRatings:audits.filter(a=>Number(a.score)<=2).length
  };
}
// ================= 90-DAY CREW POSITION EVALUATION =================
let crewKpiRows=[];
let crewKpiLoadError='';
function crewKpiLabel(value){
  return ({PROMOTION_CANDIDATE:'Kandidat promosi',REVIEW_DOWNWARD:'Perlu review penurunan',MONITOR:'Monitor',NO_DATA:'Belum ada penilaian',INSUFFICIENT_DATA:'Belum memenuhi syarat evaluasi'})[value]||value||'—';
}
function crewKpiBadge(value){
  const cls=value==='PROMOTION_CANDIDATE'?'ok':value==='REVIEW_DOWNWARD'?'bad':value==='MONITOR'?'warn':'neutral';
  return '<span class="badge '+cls+'">'+esc(crewKpiLabel(value))+'</span>';
}
async function loadCrewKpi(){
  const status=$('crewKpiStatus');
  if(!status)return;
  if(!db||!onlineMode){crewKpiLoadError='Koneksi Supabase belum aktif.';renderCrewKpi();return;}
  status.textContent='Memuat KPI 90 hari…';
  try{
    const {data,error}=await db.from('crew_kpi_90d').select('*').order('crew_name',{ascending:true});
    if(error)throw error;
    crewKpiRows=Array.isArray(data)?data:[];
    crewKpiLoadError='';
    if(['GM','OM','HR','SPV_AREA','SPV_KITCHEN'].includes(currentRole)){
      try{
        const syncResult=await db.rpc('sync_crew_evaluation_cases');
        if(syncResult.error) throw syncResult.error;
        await loadCrewEvaluationCases();
      }catch(caseErr){
        state.crewEvaluationError=caseErr?.message||'Gagal sinkronisasi kasus evaluasi';
        console.warn('Kasus KPI belum tersinkron:',state.crewEvaluationError);
        renderCrewEvaluationCases();
      }
    }
  }catch(err){
    crewKpiRows=[];
    crewKpiLoadError=err?.message||'Gagal membaca view crew_kpi_90d.';
  }
  renderCrewKpi();
}
function renderCrewKpi(){
  const host=$('crewKpiList'),summary=$('crewKpiSummary'),status=$('crewKpiStatus');
  if(!host||!summary||!status)return;
  if(crewKpiLoadError){
    summary.innerHTML='';
    status.textContent='KPI belum dapat dimuat: '+crewKpiLoadError+' Pastikan migrasi KPI 90 hari sudah dijalankan dan akses view tersedia.';
    host.innerHTML='<div class="empty">Belum ada data evaluasi yang dapat ditampilkan.</div>';
    return;
  }
  const counts=['PROMOTION_CANDIDATE','REVIEW_DOWNWARD','MONITOR','NO_DATA','INSUFFICIENT_DATA'].map(k=>[k,crewKpiRows.filter(r=>r.recommendation===k).length]);
  summary.innerHTML=counts.map(([k,v])=>'<div class="kpi"><div class="v">'+v+'</div><div class="l">'+esc(crewKpiLabel(k))+'</div></div>').join('');
  const q=norm($('crewKpiSearch')?.value||'');
  const filter=$('crewKpiRecommendationFilter')?.value||'ALL';
  const rows=crewKpiRows.filter(r=>(filter==='ALL'||r.recommendation===filter)&&(!q||[r.crew_id,r.crew_name,r.current_outlet,r.master_position].some(v=>norm(v).includes(q))));
  status.textContent=rows.length+' crew ditampilkan · Pengamatan rolling 90 hari · Syarat kasus otomatis: minimal 30 hari aktif berbeda.';
  host.innerHTML=rows.map(r=>{
    const score=r.avg_score_90d===null||r.avg_score_90d===undefined?'—':Number(r.avg_score_90d).toFixed(2);
    const sample=Number(r.audit_session_count_90d||0);
    const indicatorCount=Number(r.total_indicator_ratings_90d||0);
    const activeDays=Number(r.active_days_90d||0);
    const observationDays=Math.min(90,Number(r.observation_days||0));
    const actionable=['OM','HR','SPV_AREA','SPV_KITCHEN','OM_HR_SPV'].includes(currentRole) && ['PROMOTION_CANDIDATE','REVIEW_DOWNWARD'].includes(r.recommendation);
    const actionLabel=r.recommendation==='PROMOTION_CANDIDATE'?'Buat pengajuan promosi':'Buat pengajuan demosi';
    return '<article class="crew-performance-card"><div class="crew-performance-card-head"><div class="crew-performance-identity"><strong>'+esc(r.crew_name||'Nama tidak tersedia')+'</strong><span class="master-id">'+esc(r.crew_id||'')+'</span><div class="row-sub">'+esc(r.current_outlet||'Outlet tidak tercatat')+' · '+esc(r.master_position||'Jabatan tidak tercatat')+'</div></div><div class="crew-performance-score"><strong>'+score+'</strong><small>Rata-rata / 5</small></div></div><div class="crew-performance-metrics"><span class="mini">'+indicatorCount+' penilaian indikator valid</span><span class="mini">'+activeDays+'/30 hari aktif</span><span class="mini">'+observationDays+'/90 hari pengamatan</span><span class="mini">'+sample+' sesi audit (informasi)</span><span class="mini">Audit terakhir: '+esc(r.last_audit_date_90d||'—')+'</span></div><div class="row-sub">Awal pengamatan: '+esc(r.first_valid_audit_date||'Belum ada audit valid')+'</div>'+crewKpiBadge(r.recommendation)+(actionable?'<div style="margin-top:12px"><button type="button" class="primary-btn small-btn" data-kpi-request="'+esc(r.crew_id)+'" data-kpi-request-type="'+(r.recommendation==='PROMOTION_CANDIDATE'?'promotion':'demotion')+'">'+actionLabel+'</button></div>':'')+'</article>';;
  }).join('')||'<div class="empty">Tidak ada crew sesuai filter.</div>';
  host.querySelectorAll('[data-kpi-request]').forEach(button=>button.addEventListener('click',()=>{
    const crewId=button.dataset.kpiRequest;
    const type=button.dataset.kpiRequestType;
    const row=crewKpiRows.find(item=>String(item.crew_id)===String(crewId));
    if(!row || !['promotion','demotion'].includes(type))return;
    if(!canSubmitRoleRequest()){showToast('Role akun ini tidak dapat mengajukan perubahan jabatan.');return;}
    $('roleRequestType').value=type;
    updateRoleRequestTypeFields();
    const crewSelect=$('roleRequestCrew');
    if(crewSelect && [...crewSelect.options].some(option=>option.value===crewId))crewSelect.value=crewId;
    updateRoleRequestTypeFields();
    $('roleRequestRole').value='';
    $('roleRequestNotes').value='Rekomendasi KPI 90 hari: '+crewKpiLabel(row.recommendation)+'. Rata-rata '+Number(row.avg_score_90d).toFixed(2)+'/5 dari '+Number(row.total_indicator_ratings_90d||0)+' penilaian indikator valid. Hari aktif '+Number(row.active_days_90d||0)+'/30; masa pengamatan '+Math.min(90,Number(row.observation_days||0))+'/90 hari. Tercatat '+Number(row.audit_session_count_90d||0)+' sesi audit. Target jabatan ditentukan melalui review manajemen.';
    switchTab('rolechange');
    $('roleRequestFormCard')?.scrollIntoView({behavior:'smooth',block:'start'});
    showToast('Crew dan jenis pengajuan diisi dari rekomendasi KPI. Pilih jabatan tujuan sebelum mengirim.');
  }));
}
// ================= END 90-DAY CREW POSITION EVALUATION =================

async function loadCrewEvaluationCases(){
  if(!db||!onlineMode)return;
  try{
    const {data,error}=await db.from('crew_evaluation_cases').select('*,crew_evaluation_investigations(*),crew_evaluation_reviews(*)').order('detected_at',{ascending:false}).limit(200);
    if(error)throw error;
    state.crewEvaluationCases=data||[];
    state.crewEvaluationError='';
  }catch(err){state.crewEvaluationCases=[];state.crewEvaluationError=err?.message||'Gagal memuat kasus evaluasi';}
  renderCrewEvaluationCases();
}
function renderCrewEvaluationCases(){
  const host=$('crewEvaluationCaseList');if(!host)return;
  const panel=$('crewEvaluationWorkflow');
  if(panel)panel.hidden=!['GM','OM','HR','SPV_AREA','SPV_KITCHEN'].includes(currentRole);
  if(state.crewEvaluationError){host.innerHTML='<div class="empty">Kasus evaluasi belum dapat dimuat: '+esc(state.crewEvaluationError)+'</div>';return;}
  const canInvestigate=['SPV_AREA','SPV_KITCHEN'].includes(currentRole);
  const canReview=['GM','OM','HR'].includes(currentRole);
  const labels={PENDING_INVESTIGATION:'Menunggu investigasi SPV',INVESTIGATION_PROCESS:'Investigasi berjalan',INVESTIGATION_SUBMITTED:'Laporan SPV terkirim',MANAGEMENT_REVIEW:'Review manajemen',NEED_REVISION:'Perlu revisi investigasi',APPROVED:'Disetujui manajemen',REJECTED:'Ditolak',EXECUTED:'Perubahan dieksekusi',CANCELLED:'Dibatalkan'};
  const recommendationLabels={PROMOTION:'Promosi',DEMOTION:'Demosi',DEACTIVATE:'Nonaktifkan Crew',MONITOR:'Monitor',NO_CHANGE:'Tidak ada perubahan',FURTHER_COACHING:'Coaching lanjutan'};
  const positionLabels={outlet_leader:'Outlet Leader',headbar:'Headbar',assistant_head_bar:'Assistant Head Bar',full_time:'Fulltime',part_time:'Part time'};
  const reportField=(label,value)=>'<div class="evaluation-report-field"><strong>'+esc(label)+'</strong><div>'+esc(value||'—')+'</div></div>';
  const formatReportDate=value=>{
    if(!value)return '—';
    const date=new Date(value);
    return Number.isNaN(date.getTime())?esc(value):esc(date.toLocaleString('id-ID',{timeZone:'Asia/Jakarta',dateStyle:'medium',timeStyle:'short'})+' WIB');
  };
  const allCases=state.crewEvaluationCases||[];
  const activeCases=allCases.filter(row=>row.status!=='CANCELLED');
  const cancelledCases=allCases.filter(row=>row.status==='CANCELLED');
  const renderCaseCards=caseRows=>caseRows.map(row=>{
    const investigationRelation=row.crew_evaluation_investigations;
    const inv=Array.isArray(investigationRelation)?(investigationRelation[0]||null):(investigationRelation&&typeof investigationRelation==='object'?investigationRelation:null);
    const reviews=Array.isArray(row.crew_evaluation_reviews)?row.crew_evaluation_reviews:[];
    const type=row.case_type==='promotion'?'KANDIDAT PROMOSI':'REVIEW DEMOSI';
    const investigationForm=canInvestigate&&['PENDING_INVESTIGATION','INVESTIGATION_PROCESS','NEED_REVISION'].includes(row.status)?'<details class="evaluation-investigation"><summary>Isi laporan investigasi lapangan</summary><form data-eval-investigation="'+esc(row.id)+'" class="master-fields"><label class="full">Kondisi outlet<textarea name="outlet_condition" required></textarea></label><label class="full">Performa aktual crew<textarea name="crew_performance" required></textarea></label><label class="full">Pemahaman dan penerapan SOP<textarea name="sop_understanding" required></textarea></label><label class="full">Riwayat coaching<textarea name="coaching_history"></textarea></label><label class="full">Analisis akar masalah<textarea name="root_cause" required></textarea></label><label>Rekomendasi SPV<select name="recommended_action" required><option value="" selected disabled>Pilih rekomendasi hasil investigasi</option><option value="PROMOTION">Promosi</option><option value="DEMOTION">Demosi</option><option value="DEACTIVATE">Nonaktifkan Crew</option><option value="MONITOR">Monitor</option><option value="NO_CHANGE">Tidak ada perubahan</option><option value="FURTHER_COACHING">Coaching lanjutan</option></select></label><label>Jabatan yang direkomendasikan<select name="recommended_position" disabled><option value="">Pilih promosi/demosi dahulu</option></select></label><label class="full">Unggah foto bukti investigasi<div class="indicator-evidence-actions"><button type="button" class="ghost-btn" data-investigation-camera>📷 Ambil Foto</button><button type="button" class="ghost-btn" data-investigation-gallery>＋ Upload dari Galeri</button></div><input class="evidence-file-input" type="file" name="investigation_photos" accept="image/*" multiple data-investigation-photo-input aria-label="Pilih foto bukti investigasi"><small class="muted">Pilih Ambil Foto untuk menggunakan kamera atau Upload dari Galeri untuk memilih foto yang sudah tersimpan. Maksimal 5 foto.</small><div class="investigation-photo-preview" data-investigation-preview></div></label><label class="full">Bukti / URL evidence tambahan<textarea name="evidence_urls" placeholder="Opsional: masukkan URL dokumen atau bukti eksternal, satu URL per baris"></textarea></label><label class="full">Catatan laporan<textarea name="report_notes"></textarea></label><button class="primary-btn" type="submit">Kirim laporan investigasi</button></form></details>':'';
    const approvalLabel=inv?.recommended_action==='DEACTIVATE'?'Setujui & nonaktifkan crew':'Setujui rekomendasi';
    const managerActions=canReview&&['INVESTIGATION_SUBMITTED','MANAGEMENT_REVIEW','NEED_REVISION'].includes(row.status)?'<div class="role-request-actions evaluation-report-actions"><button class="ghost-btn small-btn" data-eval-review="REVIEWED" data-case-id="'+esc(row.id)+'">Tandai sudah direview</button><button class="ghost-btn small-btn" data-eval-review="REQUEST_REVISION" data-case-id="'+esc(row.id)+'">Minta revisi</button><button class="primary-btn small-btn" data-eval-review="APPROVED" data-case-id="'+esc(row.id)+'">'+approvalLabel+'</button><button class="danger-btn small-btn" data-eval-review="REJECTED" data-case-id="'+esc(row.id)+'">Tolak</button></div>':'';
    const evidenceItems=Array.isArray(inv?.evidence_urls)?inv.evidence_urls:[];
    const reviewsHtml=reviews.length?'<section class="evaluation-report-section"><h4>Riwayat Review Manajemen</h4><div class="evaluation-review-history">'+reviews.map(review=>'<article class="evaluation-review-entry"><strong>'+esc(review.reviewer_email||'Manajemen')+' · '+esc(review.reviewer_role||'')+'</strong><span>'+esc(review.action||'—')+' · '+formatReportDate(review.created_at)+'</span>'+(review.notes?'<p>'+esc(review.notes)+'</p>':'')+'</article>').join('')+'</div></section>':'';
    const reportDetails=inv?'<details class="evaluation-report" data-eval-report><summary><span><strong>Lihat Laporan Investigasi</strong><small>Investigasi oleh '+esc(inv.investigated_by_email||'SPV Area')+' · '+formatReportDate(inv.submitted_at)+'</small></span><span class="evaluation-report-summary-tag">'+esc(recommendationLabels[inv.recommended_action]||inv.recommended_action||'Rekomendasi belum tercatat')+'</span></summary><div class="evaluation-report-body"><div class="evaluation-report-meta"><span>Pelapor: <strong>'+esc(inv.investigated_by_email||'SPV Area')+'</strong></span><span>Dikirim: <strong>'+formatReportDate(inv.submitted_at)+'</strong></span></div><section class="evaluation-report-section"><h4>Hasil Investigasi Lapangan</h4><div class="evaluation-report-grid">'+reportField('Kondisi outlet',inv.outlet_condition)+reportField('Performa aktual crew',inv.crew_performance)+reportField('Pemahaman dan penerapan SOP',inv.sop_understanding)+reportField('Riwayat coaching',inv.coaching_history)+reportField('Analisis akar masalah',inv.root_cause)+'</div></section><section class="evaluation-report-section"><h4>Rekomendasi SPV Area</h4><div class="evaluation-report-grid">'+reportField('Rekomendasi',recommendationLabels[inv.recommended_action]||inv.recommended_action)+reportField('Jabatan yang direkomendasikan',positionLabels[inv.recommended_position]||inv.recommended_position||'Tidak diperlukan untuk rekomendasi ini')+reportField('Catatan laporan',inv.report_notes)+'</div></section><section class="evaluation-report-section"><h4>Bukti Investigasi</h4><p class="evaluation-report-hint">'+(evidenceItems.length?evidenceItems.length+' item bukti tersimpan. Pilih foto untuk memperbesar atau tautan untuk membuka dokumen.':'Belum ada foto atau URL evidence pada laporan ini.')+'</p><div class="investigation-evidence-grid" data-eval-evidence="'+esc(JSON.stringify(evidenceItems))+'"></div></section>'+reviewsHtml+managerActions+'</div></details>':'';
    const resolutionNote=row.system_resolution_note?'<p class="performance-method-note">'+esc(row.system_resolution_note)+'</p>':'';
    return '<article class="crew-performance-card"><div class="crew-performance-card-head"><div class="crew-performance-identity"><strong>'+esc(row.crew_name)+'</strong><span class="master-id">'+esc(row.crew_id)+'</span><div class="row-sub">'+esc(row.outlet||'-')+' · '+esc(row.current_position||'-')+'</div></div><div class="crew-performance-score"><strong>'+Number(row.avg_score).toFixed(2)+'</strong><small>KPI / 5</small></div></div><div class="crew-performance-metrics"><span class="mini">'+type+'</span><span class="mini">'+row.indicator_count+' penilaian indikator</span><span class="mini">'+Number(row.active_days_count||0)+' hari aktif</span><span class="mini">'+row.audit_session_count+' sesi audit</span><span class="mini">'+esc(row.last_audit_date||'-')+'</span></div>'+statusBadge(labels[row.status]||row.status)+resolutionNote+reportDetails+investigationForm+'</article>';
  }).join('');
  host.innerHTML=renderCaseCards(activeCases)+(cancelledCases.length?'<details class="evaluation-report"><summary>Riwayat kasus dibatalkan ('+cancelledCases.length+')</summary>'+renderCaseCards(cancelledCases)+'</details>':'');
  if(!host.innerHTML)host.innerHTML='<div class="empty">Belum ada kasus evaluasi KPI yang perlu ditindaklanjuti.</div>';

  // Signed URLs for private Storage objects are generated when a report is opened,
  // not when the case list first renders, so the link stays fresh for review.
  host.querySelectorAll('details[data-eval-report]').forEach(details=>{
    details.addEventListener('toggle',async()=>{
      const node=details.querySelector('[data-eval-evidence]');
      if(!node)return;
      if(!details.open){node.dataset.loaded='false';node.innerHTML='';return;}
      if(node.dataset.loading==='true'||node.dataset.loaded==='true')return;
      node.dataset.loading='true';
      let values=[];try{values=JSON.parse(node.dataset.evalEvidence||'[]');}catch(_err){}
      const html=await Promise.all(values.map(async(value,index)=>{
        const stored=String(value||'').trim();
        const resolved=evidenceStoragePath(stored);
        if(resolved.kind==='none')return '<div class="evaluation-evidence-unavailable">Bukti '+(index+1)+' tidak dapat dibaca.</div>';
        const looksLikeImage=resolved.kind==='path'||/^(data:image\/|blob:)/i.test(stored)||/\.(png|jpe?g|webp|gif|bmp|avif)(?:[?#]|$)/i.test(stored);
        if(looksLikeImage){
          const url=await evidenceDisplayUrl(stored);
          if(!url)return '<div class="evaluation-evidence-unavailable">Foto bukti '+(index+1)+' tidak dapat dimuat. Periksa izin Storage atau koneksi.</div>';
          return '<a class="evidence-thumb" href="'+esc(url)+'" target="_blank" rel="noopener noreferrer"><img src="'+esc(url)+'" alt="Foto bukti investigasi '+(index+1)+'"><span>Foto bukti '+(index+1)+'</span></a>';
        }
        if(resolved.kind==='direct'&&/^https?:\/\//i.test(resolved.url)){
          return '<a class="evaluation-evidence-link" href="'+esc(resolved.url)+'" target="_blank" rel="noopener noreferrer"><strong>Dokumen / URL evidence '+(index+1)+'</strong><span>'+esc(resolved.url)+'</span></a>';
        }
        return '<div class="evaluation-evidence-unavailable">Bukti '+(index+1)+' memiliki format atau alamat yang tidak didukung.</div>';
      }));
      node.innerHTML=html.join('')||'<div class="empty">Belum ada bukti investigasi.</div>';
      node.dataset.loading='false';
      node.dataset.loaded='true';
    });
  });
}
function updateInvestigationPositionOptions(form){
  const action=form.querySelector('[name="recommended_action"]')?.value||'';
  const select=form.querySelector('[name="recommended_position"]');if(!select)return;
  const rawCurrent=String((state.crewEvaluationCases||[]).find(x=>String(x.id)===String(form.dataset.evalInvestigation))?.current_position||'').toLowerCase().replace(/[ _-]/g,'');
  // Outlet Leader dan Headbar adalah satu level jabatan yang sama.
  const current=['outletleader','headbar'].includes(rawCurrent)?'supervisor':rawCurrent;
  const options=[['outlet_leader','Outlet Leader'],['headbar','Headbar'],['assistant_head_bar','Assistant Head Bar'],['full_time','Fulltime'],['part_time','Part time']];
  const transitions={
    promotion:{parttime:['full_time','assistant_head_bar','headbar','outlet_leader'],fulltime:['assistant_head_bar','headbar','outlet_leader'],assistantheadbar:['headbar','outlet_leader'],supervisor:[]},
    demotion:{supervisor:['assistant_head_bar','full_time','part_time'],assistantheadbar:['full_time','part_time'],fulltime:['part_time']}
  };
  const recommendation=form.querySelector('[name="recommended_action"]');
  if(recommendation){
    const promoOption=recommendation.querySelector('option[value="PROMOTION"]');
    const demoOption=recommendation.querySelector('option[value="DEMOTION"]');
    if(promoOption)promoOption.disabled=!(transitions.promotion[current]||[]).length;
    if(demoOption)demoOption.disabled=!(transitions.demotion[current]||[]).length;
    if((action==='PROMOTION'&&promoOption?.disabled)||(action==='DEMOTION'&&demoOption?.disabled))recommendation.value='';
  }
  let allowed=options;
  if(action==='PROMOTION')allowed=options.filter(([v])=>(transitions.promotion[current]||[]).includes(v));
  else if(action==='DEMOTION')allowed=options.filter(([v])=>(transitions.demotion[current]||[]).includes(v));
  else allowed=[];
  select.innerHTML='<option value="">'+(['PROMOTION','DEMOTION'].includes(action)?'Pilih jabatan tujuan':'Tidak diperlukan untuk rekomendasi ini')+'</option>'+allowed.map(([v,label])=>'<option value="'+v+'">'+label+'</option>').join('');
  select.disabled=!['PROMOTION','DEMOTION'].includes(action)||!allowed.length;
  select.required=['PROMOTION','DEMOTION'].includes(action);
}
function compressInvestigationImage(file){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onerror=()=>reject(new Error('Gagal membaca foto.'));
    reader.onload=()=>{const img=new Image();img.onerror=()=>reject(new Error('Format foto tidak dapat dibaca.'));
      img.onload=()=>{const max=1600,scale=Math.min(1,max/Math.max(img.width,img.height));const canvas=document.createElement('canvas');canvas.width=Math.round(img.width*scale);canvas.height=Math.round(img.height*scale);canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);const result=canvas.toDataURL('image/jpeg',.78);if(result.length>7*1024*1024)reject(new Error('Ukuran foto masih terlalu besar.'));else resolve(result);};
      img.src=reader.result;};reader.readAsDataURL(file);
  });
}
$('crewEvaluationCaseList')?.addEventListener('click',e=>{
  const camera=e.target.closest('[data-investigation-camera]');
  const gallery=e.target.closest('[data-investigation-gallery]');
  if(!camera&&!gallery)return;
  const form=e.target.closest('[data-eval-investigation]');
  const input=form?.querySelector('[data-investigation-photo-input]');
  if(!input)return;
  if(camera)input.setAttribute('capture','environment');
  else input.removeAttribute('capture');
  input.click();
});
$('crewEvaluationCaseList')?.addEventListener('change',async e=>{
  const form=e.target.closest('[data-eval-investigation]');if(!form)return;
  if(e.target.name==='recommended_action'){updateInvestigationPositionOptions(form);return;}
  if(e.target.name==='investigation_photos'){
    const host=form.querySelector('[data-investigation-preview]');if(!host)return;
    const files=Array.from(e.target.files||[]);
    if(files.length>5){e.target.value='';host.innerHTML='';showToast('Maksimal 5 foto untuk satu laporan investigasi.');return;}
    const invalid=files.find(file=>!file.type||!file.type.startsWith('image/'));
    if(invalid){e.target.value='';host.innerHTML='';showToast('File yang dipilih harus berupa foto/gambar.');return;}
    host.innerHTML=files.map((file,index)=>'<div class="evidence-thumb"><img alt="Preview foto investigasi '+(index+1)+'" src="'+URL.createObjectURL(file)+'"><span>'+esc(file.name)+'</span></div>').join('');
  }
});
$('crewEvaluationCaseList')?.addEventListener('submit',async e=>{
  const form=e.target.closest('[data-eval-investigation]');if(!form)return;e.preventDefault();
  const v=Object.fromEntries(new FormData(form).entries());
  const urls=String(v.evidence_urls||'').split(/\\r?\\n/).map(x=>x.trim()).filter(Boolean);
  const photoInput=form.querySelector('[name="investigation_photos"]');
  const files=Array.from(photoInput?.files||[]);
  if(files.length>5){showToast('Maksimal 5 foto untuk satu laporan investigasi.');return;}
  const action=v.recommended_action;
  if(!action){showToast('Pilih rekomendasi SPV terlebih dahulu.');return;}
  if(['PROMOTION','DEMOTION'].includes(action)&&!v.recommended_position){showToast('Pilih jabatan tujuan untuk rekomendasi promosi/demosi.');return;}
  if(!['PROMOTION','DEMOTION'].includes(action)&&v.recommended_position){showToast('Jabatan tujuan hanya berlaku untuk rekomendasi promosi/demosi.');return;}
  if(!onlineMode||!db){showToast('Koneksi internet diperlukan untuk mengirim investigasi.');return;}
  const submitButton=form.querySelector('[type="submit"]');if(submitButton)submitButton.disabled=true;
  const uploadedPaths=[];
  try{
    for(const file of files){
      const dataUrl=await compressInvestigationImage(file);
      const path=await uploadEvidence(dataUrl);
      uploadedPaths.push(path);
      urls.push(path);
    }
    const {error}=await db.rpc('submit_crew_evaluation_investigation',{p_case_id:form.dataset.evalInvestigation,p_outlet_condition:v.outlet_condition,p_crew_performance:v.crew_performance,p_sop_understanding:v.sop_understanding,p_coaching_history:v.coaching_history||null,p_root_cause:v.root_cause,p_evidence_urls:urls,p_recommended_action:action,p_recommended_position:v.recommended_position||null,p_report_notes:v.report_notes||null});
    if(error)throw error;showToast('Laporan investigasi dan bukti berhasil dikirim.');await loadCrewEvaluationCases();
  }catch(err){
    if(uploadedPaths.length)await cleanupUploadedEvidence(uploadedPaths);
    showToast('Gagal mengirim investigasi: '+(err?.message||'error'));
  }finally{if(submitButton)submitButton.disabled=false;}
});
$('crewEvaluationCaseList')?.addEventListener('click',async e=>{
  const btn=e.target.closest('[data-eval-review]');if(!btn)return;
  const caseRow=(state.crewEvaluationCases||[]).find(x=>String(x.id)===String(btn.dataset.caseId));
  const inv=Array.isArray(caseRow?.crew_evaluation_investigations)?caseRow.crew_evaluation_investigations[0]:null;
  const isDeactivationApproval=btn.dataset.evalReview==='APPROVED'&&inv?.recommended_action==='DEACTIVATE';
  if(isDeactivationApproval&&!confirm('Persetujuan ini akan mengubah status master crew menjadi NONAKTIF dan menutup penempatan aktifnya. Akun login Supabase tidak dinonaktifkan otomatis. Lanjutkan?'))return;
  const promptLabel=isDeactivationApproval?'Catatan persetujuan nonaktif (wajib):':'Catatan review (wajib untuk revisi/penolakan):';
  const notes=prompt(promptLabel,'');if(notes===null)return;
  if((['REQUEST_REVISION','REJECTED'].includes(btn.dataset.evalReview)||isDeactivationApproval)&&!notes.trim()){showToast('Catatan wajib diisi.');return;}
  try{
    const {error}=await db.rpc('review_crew_evaluation_case',{p_case_id:btn.dataset.caseId,p_action:btn.dataset.evalReview,p_notes:notes||null});
    if(error)throw error;
    showToast(isDeactivationApproval?'Rekomendasi nonaktif disetujui dan crew dinonaktifkan.':'Review berhasil disimpan.');
    await loadCrewEvaluationCases();
    if(isDeactivationApproval){
      try{
        await refreshMasterData();
        showToast('Keputusan tersimpan. Status crew dan penempatan Master Data sudah diperbarui.');
      }catch(refreshErr){
        console.warn('Keputusan nonaktif tersimpan, tetapi Master Data gagal diperbarui:',refreshErr?.message||refreshErr);
        showToast('Keputusan tersimpan, tetapi Master Data belum dapat diperbarui. Muat ulang data.');
      }
    }
  }catch(err){showToast('Gagal menyimpan review: '+(err?.message||'error'));}
});
function renderCrewPerformance(){
  const list=$('crewPerformanceList');
  if(!list)return;
  const period=$('crewPerformancePeriod');
  const outletSelect=$('crewPerformanceOutlet');
  if(outletSelect){
    const previous=outletSelect.value||'ALL';
    outletSelect.innerHTML='<option value="ALL">Semua outlet</option>'+state.outlets.map(o=>`<option value="${esc(o.name)}">${esc(o.name)}</option>`).join('');
    outletSelect.value=[...outletSelect.options].some(o=>o.value===previous)?previous:'ALL';
  }
  const query=norm($('crewPerformanceSearch')?.value||'');
  const selectedOutlet=outletSelect?.value||'ALL';
  const roster=new Map();
  // Outlet tertentu: tampilkan hanya crew dengan penempatan aktif/current di outlet itu.
  // Semua outlet: roster aktif + crew historis yang belum tercatat di roster.
  const masterRoster=crewMasterRows();
  const scopedRoster=selectedOutlet==='ALL'
    ? masterRoster
    : masterRoster.filter(c=>c.hasAssignment && String(c.outlet)===String(selectedOutlet));
  scopedRoster.forEach(c=>{if(c.name)roster.set(norm(c.name),c);});
  if(selectedOutlet==='ALL') state.audits.forEach(a=>{
    const key=norm(a.crew);
    if(key&&!roster.has(key))roster.set(key,{name:a.crew,outlet:a.outlet||'',position:a.position||'',status:'Riwayat audit'});
  });
  const rows=Array.from(roster.values()).map(c=>({...c,performance:crewPerformanceData(c.name)}))
    .filter(c=>!query||[c.name,c.crew_id,c.outlet,c.position,c.status].some(v=>norm(v).includes(query)))
    .sort((a,b)=>{
      const av=a.performance.ratingCount?a.performance.score:-1;
      const bv=b.performance.ratingCount?b.performance.score:-1;
      return bv-av || String(a.name).localeCompare(String(b.name));
    });
  list.innerHTML=rows.map(c=>{
    const p=c.performance;
    const noData=!p.ratingCount;
    const score=noData?'—':p.score.toFixed(2);
    const coverage=`${p.ratedIndicators}/${p.totalIndicators}`;
    return `<article class="crew-performance-card">
      <div class="crew-performance-card-head">
        <div class="crew-performance-identity">
          <strong>${esc(c.name)}</strong>${c.crew_id?`<span class="master-id">${esc(c.crew_id)}</span>`:''}
          <div class="row-sub">${esc(c.outlet||'Outlet tidak tercatat')} · ${esc(c.position||'Jabatan tidak tercatat')}</div>
          ${c.active===false?'<span class="badge neutral">NONAKTIF · RIWAYAT TETAP ADA</span>':''}
        </div>
        <div class="crew-performance-score"><strong>${score}</strong><small>Rata-rata / 5</small></div>
      </div>
      <div class="crew-performance-metrics">
        <span class="mini">${coverage} indikator dinilai</span>
        <span class="mini">${p.goodIndicators.length} indikator baik</span>
        <span class="mini">${p.coachingIndicators.length} perlu coaching</span>
        <span class="mini">${p.sopAssessed}/${p.sopTotal} SOP dinilai</span>
      </div>
      ${noData?'<div class="performance-no-data">Belum ada penilaian pada periode/filter ini.</div>':`<div class="bar"><span style="width:${clamp(p.score/5*100,0,100)}%"></span></div><div class="row-sub">${p.ratingCount} hasil penilaian · ${p.criticalRatings} nilai kritis (1–2)</div>`}
      <button class="ghost-btn small-btn performance-open-btn" type="button" data-performance-open="${esc(c.name)}">Buka Performance Profile →</button>
    </article>`;
  }).join('')||'<div class="empty">Crew tidak ditemukan.</div>';

  if(selectedPerformanceCrew && roster.has(norm(selectedPerformanceCrew))){
    renderCrewPerformanceDetail(selectedPerformanceCrew);
  }else if($('crewPerformanceDetail')){
    $('crewPerformanceDetail').innerHTML='<div class="empty">Pilih crew untuk melihat analisis seluruh SOP dan indikator.</div>';
  }
}
function renderCrewPerformanceDetail(name){
  const host=$('crewPerformanceDetail');
  if(!host)return;
  const p=crewPerformanceData(name);
  const crew=crewMasterRows().find(c=>norm(c.name)===norm(name));
  const best=p.sopRows.filter(s=>s.ratingCount&&s.average>=4).sort((a,b)=>b.average-a.average).slice(0,5);
  const priority=p.sopRows.filter(s=>s.ratingCount&&s.average<4).sort((a,b)=>a.average-b.average).slice(0,8);
  const showSopList=(rows,emptyText)=>rows.length?rows.map(s=>`<div class="performance-highlight-row"><div><strong>${esc(s.code)}</strong><span>${esc(s.title)}</span></div><b class="${s.average>=4?'performance-good':'performance-bad'}">${s.average.toFixed(2)} / 5</b></div>`).join(''):`<div class="empty">${emptyText}</div>`;
  const trendHtml=p.sessions.length?p.sessions.map(session=>`<div class="performance-trend-row"><div><strong>${esc(session.date||'Tanggal tidak tercatat')}</strong><small>${esc(session.sop_code)} · ${esc(session.outlet)} · ${session.indicators} indikator</small></div><div class="performance-trend-value"><b>${session.score.toFixed(2)}</b><div class="bar"><span style="width:${clamp(session.score/5*100,0,100)}%"></span></div></div></div>`).join(''):'<div class="empty">Belum ada histori audit pada periode/filter ini.</div>';
  const sopHtml=p.sopRows.map(s=>{
    const indicatorHtml=s.indicators.map((i,index)=>{
      const label=i.rated?`<span class="badge ${i.average>=4?'ok':i.average<=3?'bad':'warn'}">AVG ${i.average.toFixed(2)} · ${i.status}</span>`:'<span class="badge neutral">BELUM DINILAI</span>';
      const history=i.records.map(a=>`<div class="performance-history-entry"><div><strong>${esc(performanceAuditLabel(a))}</strong><small>${esc(a.outlet||'Outlet tidak tercatat')} · ${esc(a.shift||'Shift tidak tercatat')} · Auditor ${esc(a.auditor||'—')}</small></div><div class="performance-history-score">${scoreBadge(Number(a.score||0))}</div><button class="link-btn" type="button" data-performance-audit="${esc(a.id)}">Lihat audit & evidence</button></div>`).join('');
      return `<div class="performance-indicator-row"><div class="performance-indicator-copy"><strong>${index+1}. ${esc(i.indicator)}</strong>${i.priority==='HIGH'?'<span class="badge bad">PRIORITAS HIGH</span>':''}<small>${i.count?`${i.count} kali dinilai · ${i.good} nilai baik · ${i.coaching} perlu coaching${i.critical?` · ${i.critical} nilai kritis`:''}`:'Belum ada histori penilaian'}</small></div>${label}${i.rated?`<details class="performance-history"><summary>Lihat riwayat ${i.count} penilaian</summary>${history}</details>`:''}</div>`;
    }).join('');
    const status=s.ratingCount?(s.average>=4?'BAIK':s.average<=3?'BUTUH COACHING':'MONITOR'):'BELUM DINILAI';
    const badge=s.ratingCount?`<span class="badge ${s.average>=4?'ok':s.average<=3?'bad':'warn'}">${status}</span>`:'<span class="badge neutral">BELUM DINILAI</span>';
    return `<details class="performance-sop-card"><summary class="performance-sop-summary"><div class="performance-sop-title"><strong>${esc(s.code)}</strong><span>${esc(s.title)}</span>${badge}</div><div class="performance-sop-stat"><strong>${s.ratingCount?s.average.toFixed(2):'—'}</strong><small>Rata-rata / 5</small><span>${s.assessed}/${s.target} indikator</span></div></summary><div class="performance-sop-body"><div class="performance-sop-meta"><span class="mini">${s.goodIndicators} indikator baik</span><span class="mini">${s.coachingIndicators} perlu coaching</span><span class="mini">${s.monitorIndicators} monitor</span><span class="mini">${s.unassessed} belum dinilai</span><span class="mini">${s.ratingCount} hasil audit indikator</span></div><div class="bar"><span style="width:${clamp(s.coverage,0,100)}%"></span></div><small class="performance-coverage-label">Cakupan indikator crew pada SOP ini: ${s.coverage.toFixed(0)}%</small><div class="performance-indicator-list">${indicatorHtml||'<div class="empty">Belum ada indikator master pada SOP ini.</div>'}</div></div></details>`;
  }).join('');
  host.innerHTML=`<div class="crew-profile-top"><div><div class="section-kicker">INDIVIDUAL PERFORMANCE PROFILE</div><h2>${esc(name)}</h2><div class="row-sub">${esc(crew?.outlet||'Histori lintas outlet')} · ${esc(crew?.position||'Penempatan sebelumnya ikut dihitung dari histori audit')}</div><div class="row-sub">Periode: ${$('crewPerformancePeriod')?.selectedOptions?.[0]?.text||'Semua histori'} · Outlet filter: ${$('crewPerformanceOutlet')?.selectedOptions?.[0]?.text||'Semua outlet'}</div></div><div class="crew-profile-score"><strong>${p.ratingCount?p.score.toFixed(2):'—'}</strong><span>Rata-rata / 5</span></div></div>
    <div class="crew-performance-kpis"><div><strong>${p.ratingCount}</strong><span>Hasil penilaian</span></div><div><strong>${p.ratedIndicators}/${p.totalIndicators}</strong><span>Indikator pernah dinilai</span></div><div><strong>${p.goodIndicators.length}</strong><span>Indikator baik (avg ≥ 4)</span></div><div><strong>${p.coachingIndicators.length}</strong><span>Indikator coaching (avg ≤ 3)</span></div><div><strong>${p.sopAssessed}/${p.sopTotal}</strong><span>SOP memiliki penilaian</span></div><div><strong>${p.criticalRatings}</strong><span>Nilai kritis (1–2)</span></div></div>
    <div class="performance-summary-grid"><section class="performance-summary-section"><h3>Strength · SOP dengan performa terbaik</h3>${showSopList(best,'Belum ada SOP dengan rata-rata nilai 4 atau lebih pada filter ini.')}</section><section class="performance-summary-section"><h3>Coaching priority · SOP yang perlu perhatian</h3>${showSopList(priority,'Tidak ada SOP dengan rata-rata di bawah 4 pada filter ini.')}</section></div>
    <section class="performance-trend-section"><h3>Tren 8 sesi audit terakhir</h3>${trendHtml}</section>
    <div class="performance-section-head"><div><div class="section-kicker">SOP & INDICATOR BREAKDOWN</div><h3>Analisis seluruh ${p.sopTotal} SOP dan ${p.totalIndicators} indikator</h3><p class="row-sub">Buka setiap SOP untuk melihat indikator yang bagus, bermasalah, belum dinilai, dan riwayat audit beserta evidence.</p></div></div>
    <div class="performance-sop-list">${sopHtml||'<div class="empty">Master SOP belum tersedia.</div>'}</div>`;
  host.querySelectorAll('[data-performance-audit]').forEach(button=>button.addEventListener('click',()=>{
    const audit=p.audits.find(a=>String(a.id)===String(button.dataset.performanceAudit));
    if(audit)showAuditDetail(audit);
  }));
}
function openCrewPerformance(name){
  selectedPerformanceCrew=name;
  renderCrewPerformanceDetail(name);
  $('crewPerformanceDetail')?.scrollIntoView({behavior:'smooth',block:'start'});
}
// ================= END CREW PERFORMANCE =================


function accountRoleLabel(role){
  const labels={gm:'GM',om:'OM',spv_area:'SPV Area',spv_kitchen:'SPV Kitchen',hr:'HR',headbar:'Headbar / Outlet Leader'};
  return labels[norm(role)] || (role?'Role tidak dikenal':'Belum diberi role');
}
function formatAccountDate(value){
  if(!value)return 'Belum pernah login';
  const date=new Date(value);
  return Number.isNaN(date.getTime())?'-':date.toLocaleString('id-ID',{timeZone:'Asia/Jakarta',dateStyle:'medium',timeStyle:'short'})+' WIB';
}
async function loadAccountRoleManagement(){
  if(!db || !onlineMode || !currentUserId || !canViewAccountRoleManagement())return;
  try{
    const [accountsResult,requestsResult]=await Promise.all([
      db.rpc('list_account_role_management'),
      db.from('account_role_change_requests').select('*').order('created_at',{ascending:false}).limit(100)
    ]);
    if(accountsResult.error)throw accountsResult.error;
    if(requestsResult.error)throw requestsResult.error;
    state.accountRoleAccounts=accountsResult.data||[];
    state.accountRoleRequests=requestsResult.data||[];
    state.accountRoleError='';
  }catch(err){
    state.accountRoleError=err?.message||'Gagal memuat data Role Management.';
    state.accountRoleAccounts=[];
    state.accountRoleRequests=[];
    console.warn('Role Management tidak dapat dimuat:',state.accountRoleError);
  }
  renderAccountRoleManagement();
}
function renderAccountRoleManagement(){
  if(!canViewAccountRoleManagement())return;
  const accountsHost=$('accountRoleAccountList');
  const requestsHost=$('accountRoleRequestList');
  const targetSelect=$('accountRoleTarget');
  const requestedRoleSelect=$('accountRoleRequested');
  const requestForm=$('accountRoleRequestForm');
  const requestFormSection=requestForm?.closest('section');
  const isSpvArea=['SPV_AREA','SPV_KITCHEN'].includes(currentRole);
  const canSubmit=canSubmitAccountRoleChange();
  if(requestFormSection)requestFormSection.hidden=!canSubmit;
  if(!accountsHost||!requestsHost||!targetSelect)return;
  if(state.accountRoleError){
    accountsHost.innerHTML='<div class="empty">Data akun belum dapat dimuat: '+esc(state.accountRoleError)+'</div>';
    requestsHost.innerHTML='<div class="empty">Data pengajuan role belum dapat dimuat.</div>';
    targetSelect.innerHTML='<option value="">Data akun belum tersedia</option>';
    targetSelect.disabled=true;
    return;
  }

  const previousTarget=targetSelect.value;
  const accounts=state.accountRoleAccounts||[];
  const visibleAccounts=isSpvArea?accounts.filter(account=>norm(account.account_role)==='headbar'):accounts;
  accountsHost.innerHTML=visibleAccounts.map(account=>{
    const status=String(account.account_status||'ACTIVE').toUpperCase();
    const lastLogin=account.last_sign_in_at?formatAccountDate(account.last_sign_in_at):'Belum pernah login';
    const role=accountRoleLabel(account.account_role);
    return '<article class="account-role-card"><div class="account-role-card-head"><strong>'+esc(account.email||'Email tidak tersedia')+'</strong>'+statusBadge(status)+'</div><div class="account-role-current"><span>Role saat ini</span><strong>'+esc(role)+'</strong></div><div class="account-role-meta">Login terakhir: '+esc(lastLogin)+'</div></article>';
  }).join('')||(isSpvArea?'<div class="empty">Belum ada akun Headbar yang dapat diajukan.</div>':'<div class="empty">Belum ada akun yang terdaftar.</div>');

  const targets=accounts.filter(account=>String(account.user_id)!==String(currentUserId) && (!isSpvArea || norm(account.account_role)==='headbar'));
  targetSelect.innerHTML='<option value="">Pilih akun yang akan diberi role</option>'+targets.map(account=>
    '<option value="'+esc(account.user_id)+'">'+esc(account.email||account.user_id)+' · '+esc(accountRoleLabel(account.account_role))+'</option>'
  ).join('');
  targetSelect.disabled=!canSubmit || targets.length===0;
  if(targets.some(account=>String(account.user_id)===previousTarget))targetSelect.value=previousTarget;
  if(requestedRoleSelect){
    const oldRole=requestedRoleSelect.value;
    const roleChoices=isSpvArea?[['spv_area','SPV Area']]:[['gm','GM'],['om','OM'],['spv_area','SPV Area'],['spv_kitchen','SPV Kitchen'],['hr','HR'],['headbar','Headbar / Outlet Leader']];
    requestedRoleSelect.innerHTML='<option value="">Pilih role tujuan</option>'+roleChoices.map(([value,label])=>'<option value="'+value+'">'+label+'</option>').join('');
    if(roleChoices.some(([value])=>value===oldRole))requestedRoleSelect.value=oldRole;
    requestedRoleSelect.disabled=!canSubmit;
  }
  const requestIntro=$('accountRoleRequestIntro');
  if(requestIntro)requestIntro.textContent=isSpvArea
    ? 'SPV Area hanya dapat mengajukan perubahan akun Headbar menjadi SPV Area. Semua perubahan wajib menunggu persetujuan GM.'
    : 'GM, OM, dan HR dapat mengajukan pemberian atau perubahan role. Semua perubahan wajib menunggu persetujuan GM.';
  const requests=state.accountRoleRequests||[];
  requestsHost.innerHTML=requests.map(request=>{
    const pending=norm(request.status)==='pending';
    const previous=accountRoleLabel(request.previous_role);
    const requested=accountRoleLabel(request.requested_role);
    const created=formatAccountDate(request.created_at);
    const reviewer=request.reviewer_email
      ? '<p class="account-role-note">Diputuskan oleh <strong>'+esc(request.reviewer_email)+'</strong> · '+esc(formatAccountDate(request.reviewed_at))+'</p>'
      : '';
    const decision=pending&&currentRole==='GM'
      ? '<div class="role-request-actions"><button class="primary-btn small-btn" type="button" data-account-role-review="approve" data-account-role-request-id="'+esc(request.id)+'">Setujui &amp; Terapkan</button><button class="ghost-btn small-btn" type="button" data-account-role-review="reject" data-account-role-request-id="'+esc(request.id)+'">Tolak</button></div>'
      : '';
    return '<article class="account-role-request-card"><div class="role-request-head"><div><strong>'+esc(request.target_email)+'</strong><div class="role-request-meta">Diajukan oleh '+esc(request.requester_email)+' · '+esc(accountRoleLabel(request.requester_role))+' · '+esc(created)+'</div></div>'+statusBadge(String(request.status||'pending').toUpperCase())+'</div><div class="account-role-transition"><span>'+esc(previous)+'</span><strong>→</strong><span>'+esc(requested)+'</span></div><p class="account-role-note">'+esc(request.notes||'Tidak ada alasan yang dicantumkan.')+'</p>'+(request.review_notes?'<p class="account-role-note"><strong>Catatan GM:</strong> '+esc(request.review_notes)+'</p>':'')+reviewer+decision+'</article>';
  }).join('')||'<div class="empty">Belum ada pengajuan perubahan role.</div>';
}
async function refreshCurrentUserRole(){
  if(!db||!onlineMode||!currentUserId)return;
  try{
    const {data,error}=await db.from('user_roles').select('role').eq('user_id',currentUserId);
    if(error)throw error;
    const nextRole=resolveRole((data||[]).map(row=>row.role));
    if(nextRole==='UNKNOWN'){
      await db.auth.signOut();
      onlineMode=false;
      currentUserEmail='';currentUserId='';currentRole='UNKNOWN';currentUserOutletNames=new Set();
      state.accountRoleAccounts=[];state.accountRoleRequests=[];state.accountRoleError='';
      showLoginScreen('Role akun Anda telah dicabut. Hubungi GM.');
      return;
    }
    if(nextRole!==currentRole){
      currentRole=nextRole;
      applyRoleAccess();
      renderAll();
      if(canViewAccountRoleManagement())await loadAccountRoleManagement();
      showToast('Role akun diperbarui menjadi '+accountRoleLabel((data||[])[0]?.role)+'.');
    }
  }catch(err){
    console.warn('Gagal memperbarui role sesi:',err?.message||err);
  }
}
$('accountRoleRequestForm')?.addEventListener('submit',async e=>{
  e.preventDefault();
  if(!canSubmitAccountRoleChange()||!db||!onlineMode){showToast('Role akun ini tidak dapat mengajukan perubahan role.');return;}
  const target=$('accountRoleTarget')?.value||'';
  const requestedRole=$('accountRoleRequested')?.value||'';
  const notes=$('accountRoleReason')?.value.trim()||'';
  if(!target){showToast('Pilih akun terlebih dahulu.');return;}
  if(!requestedRole){showToast('Pilih role tujuan.');return;}
  if(!notes){showToast('Alasan perubahan role wajib diisi.');return;}
  if(['SPV_AREA','SPV_KITCHEN'].includes(currentRole) && requestedRole!=='spv_area'){showToast('SPV Area hanya dapat mengajukan Headbar menjadi SPV Area.');return;}
  const button=$('accountRoleSubmitBtn');
  if(button){button.disabled=true;button.textContent='Mengirim...';}
  try{
    const {data,error}=await db.rpc('submit_account_role_change_request',{
      p_target_user_id:target,p_requested_role:requestedRole,p_notes:notes
    });
    if(error)throw error;
    if(data?.success===false)throw new Error(data.message||'Pengajuan role gagal dibuat.');
    $('accountRoleRequestForm').reset();
    await loadAccountRoleManagement();
    showToast(['SPV_AREA','SPV_KITCHEN'].includes(currentRole)?'Pengajuan Headbar menjadi SPV Area berhasil dikirim ke GM.':'Pengajuan role berhasil dikirim. Perubahan menunggu persetujuan GM.');
  }catch(err){
    showToast('Gagal mengajukan perubahan role: '+(err?.message||'error'));
  }finally{
    if(button){button.disabled=false;button.textContent='Kirim Pengajuan Role';}
  }
});
$('refreshAccountRoleManagement')?.addEventListener('click',async()=>{
  await loadAccountRoleManagement();
  showToast(state.accountRoleError?'Gagal memuat Role Management.':'Daftar akun dan pengajuan role diperbarui.');
});
$('accountRoleRequestList')?.addEventListener('click',async e=>{
  const button=e.target.closest('[data-account-role-review]');
  if(!button)return;
  if(currentRole!=='GM'){showToast('Hanya GM yang dapat menyetujui perubahan role.');return;}
  if(!db||!onlineMode){showToast('Koneksi Supabase belum aktif.');return;}
  const approved=button.dataset.accountRoleReview==='approve';
  const requestId=button.dataset.accountRoleRequestId;
  if(!confirm(approved?'Setujui dan terapkan perubahan role akun ini?':'Tolak pengajuan perubahan role akun ini?'))return;
  const notes=prompt(approved?'Catatan persetujuan (opsional):':'Alasan penolakan (wajib):','');
  if(notes===null)return;
  if(!approved&&!notes.trim()){showToast('Alasan penolakan wajib diisi.');return;}
  button.disabled=true;
  try{
    const {data,error}=await db.rpc('review_account_role_change_request',{
      p_request_id:requestId,p_approved:approved,p_review_notes:notes||null
    });
    if(error)throw error;
    if(data?.success===false)throw new Error(data.message||'Keputusan role gagal diproses.');
    await loadAccountRoleManagement();
    showToast(approved?'Role akun berhasil diterapkan. Pengguna akan menerima role baru setelah sesi diperbarui.':'Pengajuan role ditolak.');
  }catch(err){
    showToast('Gagal memproses pengajuan role: '+(err?.message||'error'));
    await loadAccountRoleManagement();
  }
});

function roleLabel(role){
  const labels={gm:'GM',om:'OM',hr:'HR',spv_area:'SPV Area',headbar:'Headbar',outlet_leader:'Outlet Leader',assistant_head_bar:'Assistant Head Bar',full_time:'Fulltime',fulltime:'Fulltime',part_time:'Part time',parttime:'Part time'};
  const values=String(role || '').split(',').map(value=>value.trim()).filter(Boolean);
  return values.length ? values.map(value=>labels[norm(value)] || value).join(' / ') : '-';
}
function positionKey(value){return norm(value).replace(/[\s_-]+/g,'');}
function currentCrewPosition(crew){
  return crew?.assignment_position || crew?.master_position || crew?.position || 'Staff';
}
function canSubmitRoleRequest(){
  // SPV Area, OM, HR, and Headbar may submit within their respective limits.
  return ['OM','HR','SPV_AREA','SPV_KITCHEN','HEADBAR','OM_HR_SPV'].includes(currentRole);
}
function canApproveRoleRequests(){
  // GM, OM, and HR may approve or reject crew-position requests.
  return ['GM','OM','HR'].includes(currentRole);
}
function roleRequestCrewRows(){
  return (state.roleRequestCrews || []).map(c=>({
    crew_id:String(c.crew_id || ''),
    name:c.crew_name || c.name || String(c.crew_id || ''),
    outlet:c.outlet_name || c.outlet || '',
    position:c.crew_position || c.position || 'Staff'
  })).filter(c=>c.crew_id);
}

function buildRoleRequestCrewFallbackRows(){
  // Fallback to the current-assignment rows already loaded by the application.
  // Master position is preferred because the bulk normalization changed crews.position first.
  const masterById=new Map((state.crewMasters || []).map(m=>[String(m.crew_id || ''),m]));
  const activeOutlets=new Set((state.outlets || [])
    .filter(o=>['active','aktif'].includes(norm(o.status)))
    .map(o=>norm(o.name)));
  return (state.crews || []).map(assignment=>{
    const id=String(assignment.crew_id || '');
    const master=masterById.get(id) || {};
    const crewStatus=norm(master.status || assignment.master_status || 'aktif');
    const outlet=assignment.outlet || assignment.outlet_name || master.outlet || '';
    return {
      crew_id:id,
      crew_name:assignment.name || assignment.crew_name || master.name || id,
      outlet_name:outlet,
      crew_position:master.position || master.master_position || assignment.master_position || assignment.assignment_position || assignment.position || 'Staff',
      crew_status:crewStatus
    };
  }).filter(row=>row.crew_id && row.outlet_name &&
    ['aktif','active'].includes(row.crew_status) &&
    activeOutlets.has(norm(row.outlet_name)));
}

async function loadRoleRequestCrews(){
  if(!db || !onlineMode || !currentUserId) return;
  let rpcRows=[];
  let rpcError=null;
  try{
    const {data,error}=await db.rpc('list_role_request_crews');
    if(error) throw error;
    rpcRows=(data || []).filter(row=>row && row.crew_id);
  }catch(err){
    rpcError=err;
  }

  const masterById=new Map((state.crewMasters || []).map(m=>[String(m.crew_id || ''),m]));
  if(rpcRows.length){
    state.roleRequestCrews=rpcRows.map(row=>{
      const master=masterById.get(String(row.crew_id)) || {};
      return {
        crew_id:String(row.crew_id || ''),
        crew_name:row.crew_name || row.name || master.name || '',
        outlet_name:row.outlet_name || row.outlet || '',
        // Master and current assignment are synchronized by SQL migration v5.
        // Prefer master only as a compatibility bridge for rows created before sync.
        crew_position:master.position || row.crew_position || row.position || ''
      };
    });
    state.roleRequestCrewError='';
    state.roleRequestCrewSource='rpc';
  }else{
    const fallbackRows=buildRoleRequestCrewFallbackRows();
    if(fallbackRows.length){
      state.roleRequestCrews=fallbackRows;
      state.roleRequestCrewError='';
      state.roleRequestCrewSource='rls_scoped_fallback';
      console.warn('RPC daftar crew kosong/gagal; menggunakan penempatan aktif yang dibaca melalui RLS.',rpcError?.message || 'RPC returned 0 rows');
    }else{
      state.roleRequestCrews=[];
      state.roleRequestCrewError=rpcError?.message || 'RPC berhasil tetapi tidak ada penempatan crew aktif yang dapat dibaca. Periksa sinkronisasi posisi dan assignment outlet.';
      state.roleRequestCrewSource='empty';
      if(rpcError) console.warn('Daftar crew pengajuan tidak dapat dimuat:',state.roleRequestCrewError);
    }
  }
  renderRoleRequestFormOptions();
}
function renderRoleRequestFormOptions(){
  const crewSelect=$('roleRequestCrew');
  const roleSelect=$('roleRequestRole');
  if(!crewSelect || !roleSelect) return;
  const destinationSelect=$('roleRequestDestination');
  if(destinationSelect){
    const oldDestination=destinationSelect.value;
    const activeOutlets=(state.outlets||[]).filter(o=>['active','aktif'].includes(norm(o.status)));
    destinationSelect.innerHTML='<option value="">Pilih outlet tujuan</option>'+activeOutlets.map(o=>'<option value="'+esc(o.name)+'">'+esc(o.name)+'</option>').join('');
    if(activeOutlets.some(o=>o.name===oldDestination)) destinationSelect.value=oldDestination;
  }
  const oldCrew=crewSelect.value;
  let crews=roleRequestCrewRows();
  if(currentRole==='HEADBAR'){
    const permittedOutlets=new Set(Array.from(currentUserOutletNames).map(norm));
    crews=crews.filter(c=>permittedOutlets.has(norm(c.outlet)) && positionKey(c.position)==='parttime');
  }
  crews.sort((a,b)=>`${a.outlet} ${a.name}`.localeCompare(`${b.outlet} ${b.name}`));
  const crewPlaceholder=state.roleRequestCrewError
    ? 'Daftar crew belum tersedia — '+state.roleRequestCrewError
    : (currentRole==='HEADBAR' ? 'Tidak ada crew Part-time di outlet ini' : 'Belum ada crew aktif');
  crewSelect.innerHTML='<option value="">'+(crews.length?'Pilih crew':crewPlaceholder)+'</option>'+crews.map(c=>
    `<option value="${esc(c.crew_id)}">${esc(c.name)} · ${esc(c.outlet||'Outlet tidak diketahui')}</option>`
  ).join('');
  crewSelect.disabled=!!state.roleRequestCrewError || crews.length===0;
  if(crews.some(c=>c.crew_id===oldCrew)) crewSelect.value=oldCrew;

  const type=$('roleRequestType')?.value || 'promotion';
  const choices=currentRole==='HEADBAR'
    ? [{value:'full_time',label:'Fulltime (Part time → Fulltime)'}]
    : [
        {value:'outlet_leader',label:'Outlet Leader'},
        {value:'headbar',label:'Headbar'},
        {value:'assistant_head_bar',label:'Assistant Head Bar'},
        {value:'full_time',label:'Fulltime'},
        {value:'part_time',label:'Part time'}
      ];
  const oldRole=roleSelect.value;
  roleSelect.innerHTML='<option value="">Pilih tujuan</option>'+choices.map(x=>`<option value="${x.value}">${x.label}</option>`).join('');
  if(choices.some(x=>x.value===oldRole)) roleSelect.value=oldRole;
  updateRoleRequestTypeFields();
}
async function loadRoleChangeRequests(){
  if(!db || !onlineMode || !currentUserId) return;
  try{
    const {data,error}=await db.from('role_change_requests')
      .select('*').order('created_at',{ascending:false}).limit(200);
    if(error) throw error;
    state.roleChangeError='';
    const rows=data || [];
    // Headbar sees request history only for their assigned outlet(s), not other outlets.
    const allowedOutlets=new Set(Array.from(currentUserOutletNames).map(norm));
    state.roleChangeRequests=currentRole==='HEADBAR'
      ? rows.filter(req=>allowedOutlets.has(norm(req.subject_outlet || req.outlet || '')))
      : rows;
  }catch(err){
    state.roleChangeError=err?.message || 'Gagal membaca permohonan.';
    state.roleChangeRequests=[];
    console.warn('Pengajuan jabatan tidak dapat dimuat:',state.roleChangeError);
  }
  renderRoleChangeRequests();
}
function renderRoleChangeRequests(){
  const formCard=$('roleRequestFormCard');
  const list=$('roleRequestList');
  const intro=$('roleRequestIntro');
  const refresh=$('refreshRoleRequestsBtn');
  if(!list) return;
  const isReviewer=canApproveRoleRequests();
  const eligible=canSubmitRoleRequest();
  if(formCard) formCard.hidden=!eligible;
  if(currentRole==='HEADBAR' && refresh) refresh.hidden=false;
  const pageTitle=$('roleRequestPageTitle');
  const formTitle=$('roleRequestFormTitle');
  if(pageTitle) pageTitle.textContent=currentRole==='HEADBAR'?'Pengajuan Jabatan Crew':'Pengajuan & Approval Jabatan Crew';
  if(formTitle) formTitle.textContent=currentRole==='HEADBAR'?'Ajukan Kenaikan Jabatan':'Ajukan Perubahan Jabatan';
  if(intro){
    intro.textContent=isReviewer
      ? 'GM, OM, dan HR dapat menyetujui atau menolak. SPV Area, OM, HR, dan Headbar dapat mengajukan sesuai batas kewenangan.'
      : currentRole==='HEADBAR'
        ? 'Headbar hanya dapat mengajukan kenaikan crew Part time menjadi Full-time di outlet tanggung jawabnya.'
        : 'Pilih crew dan jabatan tujuan. SPV Area, OM, dan HR dapat mengajukan perubahan jabatan crew. Pengajuan diproses oleh GM, OM, atau HR.';
  }
  const listTitle=$('roleRequestListTitle');
  const listKicker=$('roleRequestListKicker');
  if(listTitle) listTitle.textContent=isReviewer?'Antrean Persetujuan Jabatan':'Riwayat Pengajuan';
  if(listKicker) listKicker.textContent=isReviewer?'MENUNGGU KEPUTUSAN':'RIWAYAT PENGAJUAN';
  if(refresh) refresh.textContent='Refresh';
  renderRoleRequestFormOptions();
  if(state.roleChangeError){
    list.innerHTML='<div class="empty">Data pengajuan belum dapat dimuat: '+esc(state.roleChangeError)+'</div>';
    return;
  }
  if(!state.roleChangeRequests.length){
    list.innerHTML='<div class="empty">'+(isReviewer?'Belum ada pengajuan yang perlu ditinjau.':'Belum ada riwayat pengajuan.')+'</div>';
    return;
  }
  list.innerHTML=state.roleChangeRequests.map(req=>{
    const pending=norm(req.status)==='pending';
    const who=esc(req.requester_email || req.user_id || 'Akun tidak diketahui');
    const requesterRole=roleLabel(req.requester_current_role || '-');
    const subject=esc(req.subject_crew_name || req.subject_crew_id || 'Crew tidak diketahui');
    const from=roleLabel(req.current_position || '-');
    const to=roleLabel(req.requested_role);
    const typeLabel={promotion:'PROMOSI',demotion:'DEMOSI',rolling:'ROLLING',mutation:'MUTASI',position_change:'PERUBAHAN JABATAN'}[req.request_type] || 'PENGAJUAN';
    const movement=req.request_type==='rolling'||req.request_type==='mutation';
    const movementLine=movement?' · '+esc(req.origin_outlet||req.subject_outlet||'-')+' → '+esc(req.destination_outlet||'-')+(req.effective_start_date?' · Mulai '+esc(req.effective_start_date):'')+(req.effective_end_date?' · Selesai '+esc(req.effective_end_date):''):'';
    const created=req.created_at ? new Date(req.created_at).toLocaleString('id-ID') : '-';
    const outlet=req.subject_outlet ? ' · '+esc(req.subject_outlet) : '';
    const reviewerEmail=String(req.reviewed_by_email||'').trim();
    const reviewerRole=String(req.reviewed_by_role||'').trim();
    const reviewerDetails=!pending && (reviewerEmail||reviewerRole)
      ? '<p class="role-request-note">Diputuskan oleh: <strong>'+esc(reviewerEmail||'Akun tidak diketahui')+'</strong>'+(reviewerRole?' · '+esc(roleLabel(reviewerRole)):'')+(req.reviewed_at?' · '+esc(new Date(req.reviewed_at).toLocaleString('id-ID')):'')+'</p>'
      : (!pending && req.reviewed_by ? '<p class="role-request-note">Diputuskan oleh: Akun '+esc(req.reviewed_by)+'</p>' : '');
    const reviewActions=isReviewer && pending && req.subject_crew_id && req.user_id!==currentUserId
      ? '<div class="role-request-actions"><button class="primary-btn small-btn" type="button" data-role-review="approve" data-request-id="'+esc(req.id)+'">Setujui</button><button class="ghost-btn small-btn" type="button" data-role-review="reject" data-request-id="'+esc(req.id)+'">Tolak</button></div>'
      : '';
    const legacyNotice=pending && !req.subject_crew_id ? '<p class="role-request-note">Pengajuan format lama tidak dapat diproses di alur jabatan crew. Buat pengajuan baru dengan memilih crew.</p>' : '';
    return '<article class="role-request-card"><div class="role-request-head"><div><strong>'+who+'</strong><div class="role-request-meta">'+typeLabel+' · Pemohon: '+esc(requesterRole)+' · Diajukan: '+esc(created)+'</div></div>'+statusBadge(String(req.status || 'pending').toUpperCase())+'</div><div class="role-request-change"><span>Crew: '+subject+outlet+movementLine+'</span><strong>'+esc(from)+' → '+esc(to)+'</strong></div>'+reviewerDetails+(req.notes?'<p class="role-request-note">'+esc(req.notes)+'</p>':'')+legacyNotice+reviewActions+'</article>';
  }).join('');
}


function sopProgressIsManagementViewer(){
  return ['GM','OM','HR'].includes(currentRole);
}
const SOP_PROGRESS_EXCLUDED_OUTLETS = new Set(['outlet tes 001']);
function sopProgressOutlets(){
  // Exclusion is scoped only to SOP Progress; the outlet remains active in master data.
  const active=(state.outlets||[]).filter(o=>
    String(o.status||'ACTIVE').toUpperCase()==='ACTIVE' &&
    !SOP_PROGRESS_EXCLUDED_OUTLETS.has(norm(o.name))
  );
  if(currentRole==='HEADBAR'){
    const allowed=new Set(Array.from(currentUserOutletNames).map(norm));
    return active.filter(o=>allowed.has(norm(o.name)));
  }
  // SPV Area memiliki cakupan seluruh outlet operasional; assignment per outlet
  // hanya membatasi Headbar, bukan kewenangan verifikasi SPV.
  return active;
}
function sopProgressStatusLabel(status){
  return ({
    NOT_STARTED:'Belum Mulai',IN_PROGRESS:'Dalam Proses',SUBMITTED:'Menunggu Verifikasi',
    VERIFIED:'Terverifikasi',NEEDS_REVISION:'Perlu Perbaikan'
  })[status]||status;
}
function sopProgressStatusBadge(status){
  const cls=status==='VERIFIED'?'ok':status==='SUBMITTED'?'warn':status==='NEEDS_REVISION'?'bad':status==='IN_PROGRESS'?'warn':'neutral';
  return '<span class="badge '+cls+'">'+esc(sopProgressStatusLabel(status))+'</span>';
}
async function loadSopImplementationProgress(){
  if(!db || !onlineMode) return;
  try{
    const [progress,history]=await Promise.all([
      db.from('sop_implementation_progress').select('*').order('updated_at',{ascending:false}),
      db.from('sop_implementation_progress_history').select('*').order('created_at',{ascending:false}).limit(100)
    ]);
    if(progress.error) throw progress.error;
    if(history.error) throw history.error;
    state.sopImplementationProgress=progress.data||[];
    state.sopImplementationHistory=history.data||[];
    renderSopImplementation();
    renderSopImplementationDashboard();
  }catch(err){showToast('Gagal memperbarui SOP Progress: '+(err?.message||'error'));}
}
function renderSopImplementationDashboard(){
  const host=$('dashboardSopImplementation');
  if(!host) return;
  host.hidden=!sopProgressIsManagementViewer();
  if(host.hidden) return;
  const outlets=sopProgressOutlets();
  const totalSops=state.sops.length;
  const all=state.sopImplementationProgress||[];
  const counts={VERIFIED:0,SUBMITTED:0,NEEDS_REVISION:0,IN_PROGRESS:0};
  all.forEach(row=>{if(counts[row.status]!==undefined)counts[row.status]++;});
  const total=outlets.length*totalSops;
  const verified=all.filter(x=>x.status==='VERIFIED'&&outlets.some(o=>norm(o.name)===norm(x.outlet))).length;
  const submitted=all.filter(x=>x.status==='SUBMITTED'&&outlets.some(o=>norm(o.name)===norm(x.outlet))).length;
  const revision=all.filter(x=>x.status==='NEEDS_REVISION'&&outlets.some(o=>norm(o.name)===norm(x.outlet))).length;
  const inProgress=all.filter(x=>x.status==='IN_PROGRESS'&&outlets.some(o=>norm(o.name)===norm(x.outlet))).length;
  const cards=[
    ['Terverifikasi',verified],['Menunggu Verifikasi',submitted],
    ['Perlu Perbaikan',revision],['Dalam Proses',inProgress]
  ];
  const outletRows=outlets.map(outlet=>{
    const rows=all.filter(x=>norm(x.outlet)===norm(outlet.name));
    const done=rows.filter(x=>x.status==='VERIFIED').length;
    const pending=rows.filter(x=>x.status==='SUBMITTED').length;
    const revise=rows.filter(x=>x.status==='NEEDS_REVISION').length;
    const pct=totalSops?done/totalSops*100:0;
    return '<button type="button" class="sop-progress-outlet-row" data-sop-progress-dashboard-outlet="'+esc(outlet.name)+'">'+
      '<span><strong>'+esc(outlet.name)+'</strong><small>'+done+'/'+totalSops+' SOP terverifikasi · '+pending+' menunggu · '+revise+' perlu perbaikan</small></span>'+
      '<span class="sop-progress-outlet-pct">'+pct.toFixed(0)+'%</span></button>';
  }).join('');
  $('dashboardSopImplementationSummary').innerHTML=cards.map(([label,value])=>
    '<div class="kpi"><div class="v">'+value+'</div><div class="l">'+label+'</div></div>').join('');
  $('dashboardSopImplementationList').innerHTML=outletRows||'<div class="empty">Belum ada outlet aktif untuk dipantau.</div>';
  $('dashboardSopImplementationNote').textContent='Persentase hanya menghitung SOP yang sudah diverifikasi SPV Area. Target: '+total+' kombinasi outlet × SOP.';
  document.querySelectorAll('[data-sop-progress-dashboard-outlet]').forEach(btn=>btn.addEventListener('click',()=>{
    switchTab('sopprogress');
    if($('sopProgressOutlet')) $('sopProgressOutlet').value=btn.dataset.sopProgressDashboardOutlet;
    renderSopImplementation();
  }));
}
let sopProgressRenderToken=0;
async function renderSopImplementation(){
  const host=$('sopImplementationList');
  if(!host) return;
  const outlets=sopProgressOutlets();
  const select=$('sopProgressOutlet');
  if(!select) return;
  const current=select.value;
  select.innerHTML=outlets.map(o=>'<option value="'+esc(o.name)+'">'+esc(o.name)+'</option>').join('');
  if(outlets.some(o=>o.name===current)) select.value=current;
  if(currentRole==='HEADBAR' && outlets.length) select.value=outlets[0].name;
  select.disabled=currentRole==='HEADBAR'||outlets.length<=1;
  const outlet=select.value;
  const isHeadbar=currentRole==='HEADBAR';
  const isSpv=currentRole==='SPV_AREA';
  const isManager=sopProgressIsManagementViewer();
  $('sopProgressEntryCard').hidden=!isHeadbar;
  $('sopProgressVerificationNote').hidden=!isSpv;
  $('sopProgressManagementNote').hidden=!isManager;
  const formSop=$('sopProgressSop');
  if(formSop && !formSop.dataset.ready){
    formSop.innerHTML=state.sops.map(s=>'<option value="'+esc(s.code)+'">'+esc(s.code)+' · '+esc(s.title)+'</option>').join('');
    formSop.dataset.ready='1';
  }
  const rows=state.sops.map(s=>{
    const record=(state.sopImplementationProgress||[]).find(x=>norm(x.outlet)===norm(outlet)&&x.sop_code===s.code);
    return {sop:s,record,status:record?.status||'NOT_STARTED'};
  });
  const renderToken=++sopProgressRenderToken;
  const visibleRows=(await Promise.all(rows.map(async ({sop,record,status})=>{
    const note=record?.implementation_note?'<p class="sop-progress-note">'+esc(record.implementation_note)+'</p>':'';
    const review=record?.review_note?'<p class="sop-progress-review"><strong>Catatan SPV:</strong> '+esc(record.review_note)+'</p>':'';
    const reviewActions=isSpv&&status==='SUBMITTED'
      ?'<div class="sop-progress-actions"><button type="button" class="primary-btn small-btn" data-sop-progress-review="approve" data-id="'+esc(record.id)+'">Verifikasi</button><button type="button" class="ghost-btn small-btn" data-sop-progress-review="revise" data-id="'+esc(record.id)+'">Minta Perbaikan</button></div>':'';
    const editHint=isHeadbar&&['NOT_STARTED','IN_PROGRESS','NEEDS_REVISION'].includes(status)
      ?'<div class="sop-progress-note">Pilih SOP ini pada formulir untuk memperbarui progres.</div>':'';
    let evidence='';
    if(db&&onlineMode&&record?.evidence_paths?.length){
      const urls=await Promise.all(record.evidence_paths.map(async path=>{
        const {data,error}=await db.storage.from('sop-progress-evidence').createSignedUrl(path,300);
        return !error&&data?.signedUrl?data.signedUrl:null;
      }));
      const valid=urls.filter(Boolean);
      evidence=valid.length?'<div class="sop-progress-evidence-grid">'+valid.map((url,index)=>'<a href="'+esc(url)+'" target="_blank" rel="noopener noreferrer"><img src="'+esc(url)+'" alt="Bukti SOP '+esc(sop.code)+' '+(index+1)+'" loading="lazy"></a>').join('')+'</div>':'<small class="sop-progress-meta">Foto bukti tercatat, tetapi belum dapat dimuat.</small>';
    }
    return '<article class="sop-progress-row"><div class="sop-progress-row-head"><div><strong>'+esc(sop.code)+' · '+esc(sop.title)+'</strong></div>'+sopProgressStatusBadge(status)+'</div>'+note+review+evidence+
      (record?.submitted_at?'<small class="sop-progress-meta">Dikirim: '+new Date(record.submitted_at).toLocaleString('id-ID')+'</small>':'')+
      (record?.reviewed_at?'<small class="sop-progress-meta">Ditinjau: '+new Date(record.reviewed_at).toLocaleString('id-ID')+'</small>':'')+
      reviewActions+editHint+'</article>';
  }))).join('');
  if(renderToken!==sopProgressRenderToken)return;
  host.innerHTML=outlets.length?visibleRows:'<div class="empty">Tidak ada outlet yang berada dalam cakupan akses akun ini.</div>';
  const history=(state.sopImplementationHistory||[]).filter(h=>norm(h.outlet)===norm(outlet)).slice(0,20);
  $('sopProgressHistory').innerHTML=history.map(h=>'<div class="sop-progress-history-row"><strong>'+esc(h.sop_code)+' · '+esc(sopProgressStatusLabel(h.to_status))+'</strong><small>'+new Date(h.created_at).toLocaleString('id-ID')+' · '+esc(h.outlet)+'</small>'+(h.note?'<p>'+esc(h.note)+'</p>':'')+'</div>').join('')||'<div class="empty">Belum ada riwayat perubahan untuk outlet ini.</div>';
  document.querySelectorAll('[data-sop-progress-review]').forEach(btn=>btn.addEventListener('click',async()=>{
    if(!db||!onlineMode||currentRole!=='SPV_AREA')return;
    const approved=btn.dataset.sopProgressReview==='approve';
    const note=approved?(prompt('Catatan verifikasi (opsional):','')||null):prompt('Catatan perbaikan wajib diisi:','');
    if(!approved&&!String(note||'').trim()){showToast('Catatan perbaikan wajib diisi.');return;}
    btn.disabled=true;
    try{
      const {data,error}=await db.rpc('review_sop_implementation_progress',{p_progress_id:btn.dataset.id,p_approved:approved,p_review_note:note});
      if(error)throw error;
      if(data?.success===false)throw new Error(data.message||'Verifikasi gagal.');
      await loadSopImplementationProgress();
      showToast(approved?'SOP berhasil diverifikasi.':'Permintaan perbaikan berhasil dikirim.');
    }catch(err){showToast('Gagal memproses verifikasi: '+(err?.message||'error'));btn.disabled=false;}
  }));
}
async function saveSopImplementationProgress(submitForReview){
  if(!db||!onlineMode||currentRole!=='HEADBAR'){showToast('Hanya Headbar / Outlet Leader yang dapat mengirim progres SOP.');return;}
  const outlet=$('sopProgressOutlet').value;
  const sopCode=$('sopProgressSop').value;
  const note=$('sopProgressEntryNote').value.trim();
  const selectedFiles=Array.from($('sopProgressEvidence').files||[]);
  if(selectedFiles.length>5){showToast('Maksimal 5 foto bukti.');return;}
  if(selectedFiles.some(f=>f.type!=='image/jpeg'||f.size>5*1024*1024)){showToast('Bukti harus JPG dan maksimal 5 MB per foto.');return;}
  const existing=(state.sopImplementationProgress||[]).find(x=>norm(x.outlet)===norm(outlet)&&x.sop_code===sopCode);
  if(existing&&['SUBMITTED','VERIFIED'].includes(existing.status)){showToast('Progres sedang diverifikasi atau sudah terverifikasi.');return;}
  const paths=[...(existing?.evidence_paths||[])];
  try{
    for(const file of selectedFiles){
      const path=currentUserId+'/'+Date.now()+'-'+crypto.randomUUID()+'.jpg';
      const {error:uploadError}=await db.storage.from('sop-progress-evidence').upload(path,file,{contentType:'image/jpeg',upsert:false});
      if(uploadError)throw uploadError;
      paths.push(path);
    }
    if(paths.length>5)throw new Error('Total foto bukti maksimal 5. Hapus atau ganti bukti lama melalui proses revisi bersama SPV.');
    if(submitForReview&&!paths.length)throw new Error('Lampirkan minimal satu foto bukti sebelum mengirim untuk verifikasi.');
    const {data,error}=await db.rpc('submit_sop_implementation_progress',{
      p_outlet:outlet,p_sop_code:sopCode,p_note:note,p_evidence_paths:paths,p_submit:submitForReview
    });
    if(error)throw error;
    if(data?.success===false)throw new Error(data.message||'Simpan progres gagal.');
    $('sopProgressEntryNote').value='';
    $('sopProgressEvidence').value='';
    await loadSopImplementationProgress();
    showToast(submitForReview?'Progres SOP dikirim untuk verifikasi SPV Area.':'Progres SOP disimpan sebagai Dalam Proses.');
  }catch(err){showToast('Gagal menyimpan SOP Progress: '+(err?.message||'error'));}
}

function renderAll(){
  applyRoleAccess();
  renderDashboard();
  renderRoleChangeRequests();
  renderAuditHistory();
  if(canAccessTab('sop')) renderSopControl();
  if(canAccessTab('sopprogress')) renderSopImplementation();
  if(canAccessTab('coaching')) renderCoaching();
  if(canAccessTab('master')) renderMasterData();
  if(canAccessTab('performance')) { renderCrewPerformance(); renderCrewKpi(); }
  if(canViewAccountRoleManagement()) renderAccountRoleManagement();

  if(onlineMode && db){
    let btn = document.getElementById('appLogoutBtn');

    if(!btn){
      btn = document.createElement('button');
      btn.id = 'appLogoutBtn';
      btn.textContent = 'Logout';
      btn.style.cssText =
      'position:static;display:inline-flex;align-items:center;' +
      'padding:8px 12px;background:#111827;color:#fff;' +
      'border:0;border-radius:8px;font-weight:700;cursor:pointer;';

      btn.addEventListener('click', async ()=>{
        btn.disabled = true;
        btn.textContent = 'Keluar...';

        const {error} = await db.auth.signOut();

        if(error){
          btn.disabled = false;
          btn.textContent = 'Logout';
          showToast('Logout gagal: ' + error.message);
          return;
        }

        onlineMode = false;
        currentUserEmail=''; currentUserId=''; currentRole='UNKNOWN'; currentUserOutletNames=new Set();
        state.roleChangeRequests=[]; state.roleChangeError=''; state.roleRequestCrews=[]; state.roleRequestCrewError=''; state.roleRequestCrewSource='';
        btn.remove();
        showLoginScreen();
      });

     document.getElementById('logoutSlot').appendChild(btn);
    }
  }
}
function switchTab(tab){
  if(!canAccessTab(tab)){ showToast('Akses fitur ini dibatasi untuk role Anda.'); switchTab('dashboard'); return; }
  document.querySelectorAll('.tab').forEach(x=>x.classList.toggle('active',x.dataset.tab===tab));
  document.querySelectorAll('.tab-panel').forEach(x=>x.classList.toggle('active',x.id==='tab-'+tab));
  const titles={audit:['Audit Lapangan','Input cepat, dependent dropdown, dan auto-diagnosis.'],dashboard:['Dashboard','Operational control center untuk outlet, SOP, risk, dan coaching.'],sop:['SOP Control','Pantau kesiapan master SOP dan buka detail indikator.'],sopprogress:['SOP Progress','Pantau implementasi SOP per outlet, bukti penerapan, dan verifikasi SPV Area.'],coaching:['Coaching','Kelola action, PIC, due date, dan SLA follow-up.'],performance:['Crew Performance','Analisis performa individu berdasarkan histori 32 SOP dan seluruh indikator.'],master:['Master Data','Kelola outlet, data crew, status, dan perpindahan penempatan.'],rolechange:[canApproveRoleRequests()?'Pengajuan & Approval Jabatan':'Pengajuan Jabatan','Perubahan jabatan crew melalui persetujuan HR, OM, atau GM.'],accountmanagement:['Role Management','Pengajuan dan persetujuan perubahan role akun.']};
  $('pageTitle').textContent=titles[tab][0]; $('pageSubtitle').textContent=titles[tab][1];
  if(tab==='sop') renderSopControl();
  if(tab==='sopprogress') renderSopImplementation();
  if(tab==='dashboard') renderDashboard();
  if(tab==='master') renderMasterData();
  if(tab==='performance') renderCrewPerformance();
  if(tab==='performance') loadCrewKpi();
  if(tab==='rolechange'){
    loadRoleRequestCrews();
    loadRoleChangeRequests();
  }
  if(tab==='accountmanagement' && canViewAccountRoleManagement()) loadAccountRoleManagement();
}

document.querySelectorAll('.tab').forEach(b=>b.addEventListener('click',()=>switchTab(b.dataset.tab)));
document.querySelectorAll('.master-view-btn').forEach(b=>b.addEventListener('click',()=>setMasterView(b.dataset.masterView)));

function updateRoleRequestTypeFields(){
  const typeSelect=$('roleRequestType');
  if(currentRole==='HEADBAR' && typeSelect){
    typeSelect.value='promotion';
    typeSelect.disabled=true;
  }else if(typeSelect){typeSelect.disabled=false;}
  const type=$('roleRequestType')?.value || 'promotion';
  const movement=['rolling','mutation'].includes(type);
  const destinationWrap=$('roleRequestDestinationWrap');
  const startWrap=$('roleRequestStartWrap');
  const endWrap=$('roleRequestEndWrap');
  const destinationSelect=$('roleRequestDestination');
  const startInput=$('roleRequestStartDate');
  const endInput=$('roleRequestEndDate');
  const roleSelect=$('roleRequestRole');
  const roleWrap=$('roleRequestRoleWrap');
  if(roleWrap) roleWrap.hidden=movement;
  if(roleSelect) roleSelect.required=!movement;
  if(destinationWrap) destinationWrap.hidden=!movement;
  if(startWrap) startWrap.hidden=false;
  if(endWrap) endWrap.hidden=type!=='rolling';
  if(destinationSelect) destinationSelect.required=movement;
  if(startInput){
    startInput.required=true;
    startInput.min=today();
    startInput.max='';
  }
  if(endInput){
    endInput.required=type==='rolling';
    endInput.min=startInput?.value || today();
    endInput.max='';
  }
  const crew=roleRequestCrewRows().find(c=>c.crew_id===($('roleRequestCrew')?.value||''));
  if(roleSelect){
    roleSelect.disabled=movement;
    if(movement && crew){
      const key=positionKey(crew.position);
      const map={outletleader:'outlet_leader',headbar:'headbar',assistantheadbar:'assistant_head_bar',fulltime:'full_time',parttime:'part_time'};
      roleSelect.value=map[key] || '';
    }else if(!movement){
      roleSelect.disabled=false;
    }else{
      roleSelect.value='';
    }
  }
  const intro=$('roleRequestIntro');
  if(intro){
    if(currentRole==='HEADBAR'){
      intro.textContent='Headbar hanya dapat mengajukan kenaikan crew Part time menjadi Fulltime di outlet tanggung jawabnya. Persetujuan dilakukan oleh GM, OM, atau HR.';
    }else{
      const copy={promotion:'Pengajuan kenaikan jabatan.',demotion:'Pengajuan penurunan jabatan.',rolling:'Penempatan sementara ke outlet lain; crew dijadwalkan kembali ke outlet asal pada tanggal selesai.',mutation:'Perpindahan permanen ke outlet tujuan.'};
      intro.textContent=copy[type]+' Persetujuan dilakukan oleh GM, OM, atau HR.';
    }
  }
}
$('roleRequestType')?.addEventListener('change',updateRoleRequestTypeFields);
$('roleRequestCrew')?.addEventListener('change',updateRoleRequestTypeFields);
$('roleRequestForm')?.addEventListener('submit',async e=>{
  e.preventDefault();
  if(!db || !onlineMode || !currentUserId){showToast('Login dan koneksi Supabase diperlukan.');return;}
  if(!canSubmitRoleRequest() || currentRole==='GM'){showToast('Role akun ini tidak dapat mengajukan.');return;}
  const requestType=$('roleRequestType')?.value || 'promotion';
  const subjectCrewId=$('roleRequestCrew')?.value || '';
  const subjectCrew=roleRequestCrewRows().find(c=>c.crew_id===subjectCrewId);
  const crewPositionToValue={outletleader:'outlet_leader',headbar:'headbar',assistantheadbar:'assistant_head_bar',fulltime:'full_time',parttime:'part_time'};
  const requestedRole=['rolling','mutation'].includes(requestType)
    ? (crewPositionToValue[positionKey(subjectCrew?.position)] || '')
    : norm($('roleRequestRole')?.value);
  const destinationOutlet=$('roleRequestDestination')?.value || null;
  const startDate=$('roleRequestStartDate')?.value || today();
  const endDate=$('roleRequestEndDate')?.value || null;
  const notes=$('roleRequestNotes')?.value.trim() || null;
  const choices=currentRole==='HEADBAR'?['full_time']:['outlet_leader','headbar','assistant_head_bar','full_time','part_time'];
  if(!subjectCrew){showToast('Pilih crew yang akan diajukan.');return;}
  if(currentRole==='HEADBAR' && (requestType!=='promotion' || requestedRole!=='full_time' || positionKey(subjectCrew.position)!=='parttime')){
    showToast('Headbar hanya dapat mengajukan promosi Part time menjadi Fulltime.');return;
  }
  if(['promotion','demotion'].includes(requestType) && !choices.includes(requestedRole)){showToast('Pilih jabatan tujuan.');return;}
  if(['rolling','mutation'].includes(requestType) && !requestedRole){showToast('Posisi crew saat ini tidak dikenali. Periksa data crew.');return;}
  if(['rolling','mutation'].includes(requestType)){
    if(!destinationOutlet){showToast('Pilih outlet tujuan.');return;}
    if(norm(destinationOutlet)===norm(subjectCrew.outlet)){showToast('Outlet tujuan harus berbeda dari outlet asal.');return;}
    if(!startDate){showToast('Tanggal efektif wajib diisi.');return;}
    if(requestType==='rolling' && (!endDate || endDate<=startDate)){showToast('Tanggal selesai rolling harus setelah tanggal mulai.');return;}
  }
  if(['promotion','demotion'].includes(requestType) && positionKey(subjectCrew.position)===positionKey(roleLabel(requestedRole))){
    showToast('Jabatan crew sudah sesuai dengan tujuan pengajuan.');return;
  }
  if(state.roleChangeRequests.some(r=>norm(r.status)==='pending' && String(r.subject_crew_id)===subjectCrewId)){
    showToast('Crew ini masih memiliki pengajuan yang menunggu keputusan.');return;
  }
  const btn=$('roleRequestSubmitBtn'); if(btn){btn.disabled=true;btn.textContent='Mengirim...';}
  try{
    const {error}=await db.from('role_change_requests').insert({
      user_id:currentUserId,requested_by:currentUserId,subject_crew_id:subjectCrewId,
      request_type:requestType,requested_role:requestedRole,
      destination_outlet:['rolling','mutation'].includes(requestType)?destinationOutlet:subjectCrew.outlet,
      effective_start_date:startDate,
      effective_end_date:requestType==='rolling'?endDate:null,
      status:'pending',notes
    });
    if(error) throw error;
    $('roleRequestForm').reset();
    if($('roleRequestType')) $('roleRequestType').value='promotion';
    await loadRoleChangeRequests(); await loadRoleRequestCrews(); updateRoleRequestTypeFields();
    showToast('Pengajuan berhasil dikirim untuk ditinjau GM, OM, atau HR.');
  }catch(err){showToast('Gagal mengirim pengajuan: '+(err?.message||'error'));}
  finally{if(btn){btn.disabled=false;btn.textContent='Kirim Pengajuan';}}
});
$('refreshRoleRequestsBtn')?.addEventListener('click',async()=>{
  await loadRoleRequestCrews();
  await loadRoleChangeRequests();
  showToast(state.roleChangeError?'Gagal memuat pengajuan.':state.roleRequestCrewError?'Gagal memuat daftar crew.':'Daftar crew dan pengajuan diperbarui.');
});
$('roleRequestList')?.addEventListener('click',async e=>{
  const btn=e.target.closest('[data-role-review]');
  if(!btn) return;
  if(!canApproveRoleRequests()){showToast('Hanya HR, OM, dan GM yang dapat memutuskan pengajuan.');return;}
  if(!db || !onlineMode){showToast('Koneksi Supabase belum aktif.');return;}
  const requestId=btn.dataset.requestId;
  const approve=btn.dataset.roleReview==='approve';
  const decision=approve?'menyetujui':'menolak';
  if(!confirm('Yakin '+decision+' perubahan jabatan crew ini?')) return;
  const note=prompt('Catatan approver (opsional):','') || null;
  btn.disabled=true;
  try{
    const {data,error}=await db.rpc('decide_role_change_request',{
      p_request_id:requestId,
      p_approved:approve,
      p_notes:note
    });
    if(error) throw error;
    if(data && data.success===false) throw new Error(data.message || 'Pengajuan tidak dapat diproses.');
    if(approve){
      const {data:crewRows,error:crewError}=await db.from('current_crew_assignments').select('*').order('crew_id');
      if(crewError) console.warn('Persetujuan berhasil, tetapi daftar crew belum tersinkron:',crewError.message);
      else state.crews=crewRows || [];
      const {data:masterRows,error:masterError}=await db.from('crews').select('*').order('crew_id');
      if(!masterError) state.crewMasters=masterRows || [];
      await loadRoleRequestCrews();
    }
    await loadRoleChangeRequests();
    renderAll();
    showToast(approve?'Pengajuan disetujui. Jabatan crew telah diperbarui.':'Pengajuan ditolak.');
  }catch(err){
    showToast('Gagal memproses pengajuan: '+(err?.message || 'error'));
    await loadRoleChangeRequests();
  }
});


$('outletMasterForm').addEventListener('submit', async e=>{
  e.preventDefault();
  if(!onlineMode || !db){ showToast('Login dan koneksi Supabase diperlukan untuk mengubah outlet.'); return; }
  const originalName = $('masterOutletOriginalName').value;
  const name = $('masterOutletName').value.trim();
  if(!name){ showToast('Nama outlet wajib diisi.'); return; }
  const rawLat = $('masterOutletLatitude').value.trim();
  const rawLng = $('masterOutletLongitude').value.trim();
  const record = {
    address:$('masterOutletAddress').value.trim() || null,
    photo_path:$('masterOutletPhoto').value.trim() || null,
    latitude:rawLat === '' ? null : Number(rawLat),
    longitude:rawLng === '' ? null : Number(rawLng),
    notes:$('masterOutletNotes').value.trim() || null
  };
  if((rawLat!=='' && !Number.isFinite(record.latitude)) || (rawLng!=='' && !Number.isFinite(record.longitude))){ showToast('Latitude dan longitude harus berupa angka.'); return; }
  try{
    const {data,error} = await db.rpc('save_outlet_master', {
      p_original_name: originalName || null,
      p_name: name,
      p_address: record.address,
      p_photo_path: record.photo_path,
      p_latitude: record.latitude,
      p_longitude: record.longitude,
      p_notes: record.notes
    });
    if(error) throw error;
    if(data && data.success === false) throw new Error(data.message || data.error || 'Database menolak perubahan outlet.');
    resetOutletMasterForm();
    await refreshMasterData();
    showToast(originalName ? 'Data outlet diperbarui.' : 'Outlet baru berhasil ditambahkan.');
  }catch(err){ showToast('Gagal menyimpan outlet: ' + (err?.message || 'error')); }
});
$('outletCancelBtn').addEventListener('click',resetOutletMasterForm);
$('masterOutletSearch').addEventListener('input',renderMasterOutlets);
$('masterOutletList').addEventListener('click', async e=>{
  const edit = e.target.closest('[data-outlet-edit]');
  if(edit){ startOutletEdit(edit.dataset.outletEdit); return; }
  const toggle = e.target.closest('[data-outlet-toggle]');
  if(!toggle) return;
  const outlet = state.outlets.find(o=>String(o.name)===String(toggle.dataset.outletToggle));
  if(!outlet) return;
  const nextStatus = isActiveOutlet(outlet) ? 'INACTIVE' : 'ACTIVE';
  const verb = nextStatus === 'INACTIVE' ? 'menonaktifkan' : 'mengaktifkan';
  if(!confirm(`Yakin ${verb} outlet ${outlet.name}? Riwayat audit tidak akan dihapus.`)) return;
  if(!db || !onlineMode){ showToast('Login dan koneksi Supabase diperlukan.'); return; }
  try{
    const {data,error} = await db.rpc('set_outlet_master_status', {p_name:outlet.name,p_status:nextStatus});
    if(error) throw error;
    if(data && data.success === false) throw new Error(data.message || data.error || 'Database menolak perubahan status outlet.');
    await refreshMasterData();
    showToast(`Outlet ${outlet.name} sekarang ${nextStatus}.`);
  }catch(err){ showToast('Gagal mengubah status outlet: '+(err?.message||'error')); }
});
$('masterRefreshBtn').addEventListener('click',async()=>{
  try{ await refreshMasterData(); showToast('Master Data diperbarui.'); }
  catch(err){ showToast('Gagal refresh Master Data: '+(err?.message||'error')); }
});
$('masterCrewId').addEventListener('focus',()=>{ if(!$('masterCrewId').value) $('masterCrewId').value=nextCrewId(); });
$('masterCrewForm').addEventListener('submit',async e=>{
  e.preventDefault();
  const crewId=$('masterCrewId').value.trim().toUpperCase();
  const name=$('masterCrewName').value.trim();
  const outlet=$('masterCrewOutlet').value;
  const position=$('masterCrewPosition').value;
  const startDate=$('masterCrewStartDate').value || today();
  const notes=$('masterCrewNotes').value.trim() || null;
  if(!crewId || !name || !outlet || !position){ showToast('Lengkapi ID, nama, outlet, dan jabatan crew.'); return; }
  try{
    await runCrewRpc('add_crew',{p_crew_id:crewId,p_name:name,p_outlet:outlet,p_position:position,p_start_date:startDate,p_notes:notes},'Crew berhasil ditambahkan.');
    $('masterCrewForm').reset();
    $('masterCrewId').value=nextCrewId();
    $('masterCrewStartDate').value=today();
  }catch(err){ showToast('Gagal menambah crew: '+(err?.message||'error')); }
});
$('masterCrewSearch').addEventListener('input',renderMasterCrews);
$('masterCrewStatusFilter').addEventListener('change',renderMasterCrews);
$('masterCrewList').addEventListener('click',async e=>{
  const historyButton=e.target.closest('[data-crew-history]');
  if(historyButton){
    const crewId=historyButton.dataset.crewHistory;
    const card=historyButton.closest('.master-row');
    const panel=card?.querySelector('[data-crew-history-panel]');
    if(!panel)return;
    if(!panel.hidden){panel.hidden=true;historyButton.textContent='Riwayat Penempatan';return;}
    if(!db || !onlineMode){showToast('Koneksi Supabase diperlukan untuk membaca riwayat.');return;}
    historyButton.disabled=true;
    historyButton.textContent='Memuat riwayat…';
    try{
      const {data,error}=await db.from('crew_assignments').select('outlet,position,start_date,end_date,status,notes,assignment_type,created_at').eq('crew_id',crewId).order('start_date',{ascending:false}).order('created_at',{ascending:false});
      if(error)throw error;
      const rows=Array.isArray(data)?data:[];
      const fmt=value=>{
        if(!value)return 'Sekarang';
        const m=String(value).match(/^(\\d{4})-(\\d{2})-(\\d{2})$/);
        return m?m[3]+'/'+m[2]+'/'+m[1]:esc(value);
      };
      panel.innerHTML=rows.length?'<div style="font-weight:800;margin-bottom:10px">Riwayat Penempatan · '+esc(crewId)+'</div>'+rows.map((r,index)=>`<div style="padding:10px 0;border-top:1px solid #e4e7ec">
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><strong>${esc(r.outlet)}</strong><span>· ${esc(r.position)}</span><span class="badge ${r.status==='ACTIVE'?'ok':'neutral'}">${esc(r.status==='ACTIVE'?'AKTIF':r.status==='ENDED'?'SELESAI':r.status)}</span></div>
        <div class="master-note" style="margin-top:4px">${fmt(r.start_date)} — ${fmt(r.end_date)}</div>
        ${r.assignment_type?`<div class="master-note">Jenis: ${esc(r.assignment_type)}</div>`:''}
        ${r.notes?`<div class="master-note">Catatan: ${esc(r.notes)}</div>`:''}
      </div>`).join(''):'<div class="empty">Belum ada riwayat penempatan untuk crew ini.</div>';
      panel.hidden=false;
      historyButton.textContent='Tutup Riwayat';
    }catch(err){
      showToast('Gagal memuat riwayat: '+(err?.message||'error'));
      panel.innerHTML='<div class="empty">Riwayat gagal dimuat. Periksa izin akses database.</div>';
      panel.hidden=false;
    }finally{
      historyButton.disabled=false;
    }
    return;
  }
  const edit=e.target.closest('[data-crew-edit]');
  if(edit){startCrewEdit(edit.dataset.crewEdit);return;}
  const roll=e.target.closest('[data-crew-roll]');
  const assign=e.target.closest('[data-crew-assign]');
  if(assign){
    $('crewMoveCrew').value=assign.dataset.crewAssign;
    syncCrewMoveMinimumDate();
    const crew=crewMasterRows().find(c=>String(c.crew_id)===String(assign.dataset.crewAssign));
    if(crew?.position && [...$('crewMovePosition').options].some(o=>o.value===crew.position)) $('crewMovePosition').value=crew.position;
    $('crewMoveForm').scrollIntoView({behavior:'smooth',block:'start'});
    showToast('Crew aktif belum memiliki penempatan. Pilih outlet tujuan dan tanggal mulai.');
    return;
  }
  if(roll){
    $('crewMoveCrew').value=roll.dataset.crewRoll;
    syncCrewMoveMinimumDate();
    const crew=crewMasterRows().find(c=>String(c.crew_id)===String(roll.dataset.crewRoll));
    if(crew?.outlet && [...$('crewMoveOutlet').options].some(o=>o.value===crew.outlet)) $('crewMoveOutlet').value=crew.outlet;
    if(crew?.position && [...$('crewMovePosition').options].some(o=>o.value===crew.position)) $('crewMovePosition').value=crew.position;
    $('crewMoveForm').scrollIntoView({behavior:'smooth',block:'start'});return;
  }
  const reactivate=e.target.closest('[data-crew-reactivate]');
  if(reactivate){
    $('crewReactivateCrew').value=reactivate.dataset.crewReactivate;
    $('crewReactivateForm').scrollIntoView({behavior:'smooth',block:'start'});
    showToast('Pilih outlet dan jabatan, lalu tekan Aktifkan Crew.');return;
  }
  const deactivate=e.target.closest('[data-crew-deactivate]');
  if(!deactivate)return;
  const crewId=deactivate.dataset.crewDeactivate;
  const crew=crewMasterRows().find(c=>String(c.crew_id)===String(crewId));
  if(!confirm(`Nonaktifkan ${crew?.name||crewId}? Penempatan aktif akan ditutup dan riwayat tetap disimpan.`))return;
  const notes=prompt('Catatan nonaktif (opsional):','') || null;
  try{await runCrewRpc('deactivate_crew',{p_crew_id:crewId,p_end_date:today(),p_notes:notes},`Crew ${crew?.name||crewId} dinonaktifkan.`);}
  catch(err){showToast('Gagal menonaktifkan crew: '+(err?.message||'error'));}
});
$('crewEditForm').addEventListener('submit',async e=>{
  e.preventDefault();
  if(!db || !onlineMode){showToast('Login dan koneksi Supabase diperlukan.');return;}
  const id=$('crewEditId').value;
  const name=$('crewEditName').value.trim();
  if(!name){showToast('Nama crew wajib diisi.');return;}
  try{
    const {data,error}=await db.rpc('rename_crew_master',{p_crew_id:id,p_name:name});
    if(error)throw error;
    if(data && data.success === false)throw new Error(data.message || data.error || 'Database menolak perubahan nama crew.');
    resetCrewEditForm();
    await refreshMasterData();
    showToast('Nama crew diperbarui.');
  }catch(err){showToast('Gagal mengedit crew: '+(err?.message||'error'));}
});
$('crewEditCancel').addEventListener('click',resetCrewEditForm);
function dateAfter(isoDate){
  const match=String(isoDate||'').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if(!match) return today();
  const d=new Date(Date.UTC(Number(match[1]),Number(match[2])-1,Number(match[3])));
  d.setUTCDate(d.getUTCDate()+1);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`;
}
function syncCrewMoveMinimumDate(){
  const input=$('crewMoveStartDate');
  if(!input) return;
  const id=$('crewMoveCrew')?.value;
  const crew=crewMasterRows().find(c=>String(c.crew_id)===String(id));
  const minimum=crew?.start_date ? dateAfter(crew.start_date) : today();
  input.min=minimum;
  if(!input.value || input.value < minimum) input.value=minimum;
}
$('crewMoveStartDate').value=today();
$('crewReactivateStartDate').value=today();
$('masterCrewStartDate').value=today();
$('crewMoveCrew').addEventListener('change',syncCrewMoveMinimumDate);
syncCrewMoveMinimumDate();
$('crewMoveForm').addEventListener('submit',async e=>{
  e.preventDefault();
  const crewId=$('crewMoveCrew').value, outlet=$('crewMoveOutlet').value, position=$('crewMovePosition').value;
  const startDate=$('crewMoveStartDate').value || today(), notes=$('crewMoveNotes').value.trim() || null;
  if(!crewId||!outlet||!position){showToast('Pilih crew, outlet tujuan, dan jabatan.');return;}
  const crew=crewMasterRows().find(c=>String(c.crew_id)===String(crewId));
  if(crew?.hasAssignment && crew?.start_date && startDate <= crew.start_date){
    syncCrewMoveMinimumDate();
    showToast(`Tanggal mulai perpindahan harus setelah ${crew.start_date}. Tanggal disesuaikan ke ${$('crewMoveStartDate').value}.`);
    return;
  }
  if(crew?.hasAssignment && crew?.outlet===outlet){
    if(!confirm(`Crew ini sudah ditempatkan di ${outlet}. Lanjutkan untuk membuat penempatan baru pada outlet yang sama?`))return;
  }else if(crew?.hasAssignment && !confirm(`Pindahkan ${crew?.name||crewId} ke ${outlet}? Riwayat penempatan lama akan tetap disimpan.`))return;
  else if(!crew?.hasAssignment && !confirm(`Tempatkan ${crew?.name||crewId} ke ${outlet}? Riwayat penempatan lama akan tetap disimpan.`))return;
  try{
    if(crew?.hasAssignment){
      await runCrewRpc('roll_crew',{p_crew_id:crewId,p_new_outlet:outlet,p_start_date:startDate,p_position:position,p_notes:notes},'Perpindahan crew berhasil disimpan.');
    }else{
      await runCrewRpc('assign_active_crew',{p_crew_id:crewId,p_outlet:outlet,p_start_date:startDate,p_position:position,p_notes:notes},'Penempatan crew berhasil disimpan.');
    }
    $('crewMoveForm').reset();$('crewMoveStartDate').value=today();syncCrewMoveMinimumDate();
  }catch(err){showToast('Gagal memindahkan crew: '+(err?.message||'error'));}
});
$('crewReactivateForm').addEventListener('submit',async e=>{
  e.preventDefault();
  const crewId=$('crewReactivateCrew').value, outlet=$('crewReactivateOutlet').value, position=$('crewReactivatePosition').value;
  const startDate=$('crewReactivateStartDate').value || today(), notes=$('crewReactivateNotes').value.trim() || null;
  if(!crewId||!outlet||!position){showToast('Pilih crew, outlet, dan jabatan untuk aktivasi.');return;}
  try{
    const crew=crewMasterRows().find(c=>String(c.crew_id)===String(crewId));
    await runCrewRpc('reactivate_crew',{p_crew_id:crewId,p_outlet:outlet,p_start_date:startDate,p_position:position,p_notes:notes},`Crew ${crew?.name||crewId} berhasil diaktifkan.`);
    $('crewReactivateForm').reset();$('crewReactivateStartDate').value=today();
  }catch(err){showToast('Gagal mengaktifkan crew: '+(err?.message||'error'));}
});
$('crewPerformanceSearch')?.addEventListener('input',renderCrewPerformance);
$('refreshCrewKpiBtn')?.addEventListener('click',loadCrewKpi);
$('refreshEvaluationCases')?.addEventListener('click',async()=>{await loadCrewKpi();await loadCrewEvaluationCases();});
$('crewKpiRecommendationFilter')?.addEventListener('change',renderCrewKpi);
$('crewKpiSearch')?.addEventListener('input',renderCrewKpi);
$('crewPerformancePeriod')?.addEventListener('change',renderCrewPerformance);
$('crewPerformanceOutlet')?.addEventListener('change',renderCrewPerformance);
$('crewPerformanceList')?.addEventListener('click',e=>{const button=e.target.closest('[data-performance-open]');if(button)openCrewPerformance(button.dataset.performanceOpen);});
$('rangeFilter').addEventListener('change',renderDashboard);
$('dashboardOutlet').addEventListener('change',renderDashboard);
$('sopSearch').addEventListener('input',renderSopControl);
$('sopProgressOutlet')?.addEventListener('change',renderSopImplementation);
$('sopProgressSop')?.addEventListener('change',()=>{
  const row=(state.sopImplementationProgress||[]).find(x=>norm(x.outlet)===norm($('sopProgressOutlet')?.value)&&x.sop_code===$('sopProgressSop')?.value);
  if(row&&$('sopProgressEntryNote')) $('sopProgressEntryNote').value=row.implementation_note||'';
});
$('sopProgressSaveBtn')?.addEventListener('click',()=>saveSopImplementationProgress(false));
$('sopProgressSubmitBtn')?.addEventListener('click',()=>saveSopImplementationProgress(true));
$('sopProgressRefreshBtn')?.addEventListener('click',loadSopImplementationProgress);
$('refreshBtn').addEventListener('click',async()=>{
  if(db){
    const ok=await initDB();
    showToast(ok?'Data realtime diperbarui':'Mode lokal');
  } else showToast('Mode lokal');
  renderAll();
});
$('goAuditBtn')?.addEventListener('click',()=>switchTab('audit'));
$('goSopBtn')?.addEventListener('click',()=>switchTab('sop'));
$('installBtn').addEventListener('click',async()=>{ if(window.__deferredInstall){window.__deferredInstall.prompt();window.__deferredInstall=null;} });

window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();window.__deferredInstall=e;$('installBtn').hidden=false;});
if('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(()=>{});
window.addEventListener('online',async()=>{
  if(!cfg.SUPABASE_URL)return;
  if(!onlineMode){
    const ok=await initDB();
    if(ok)await syncPending();
  }else if(db){
    await syncPending();
  }
  renderAll();
});

(async function boot(){
  initLookups();
  initFormDefaults();

  const ok = await initDB();

  if(ok){
    renderAll();
    setConnection('• Realtime aktif','connection');
    await syncPending();
    renderAll();
  }else if(!db && (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY || cfg.FORCE_LOCAL)){
    hideBootScreen();
    seedLocal();
    renderAll();
    setConnection('• Lokal / Offline','connection');
  }
})();
