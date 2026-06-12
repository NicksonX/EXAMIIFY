// ================================================
// EXAMIFY — MASTER SCRIPT
// ================================================

// ---- PAYSTACK CONFIG ----
const PAYSTACK_PUBLIC_KEY = "pk_live_a871c93b8fe7084f88d4945ac236520df03d5f06";

// ---- ADMIN CONFIG ----
const ADMIN_PASSWORD = "examify_admin_2025";

// ================================================
// STATE
// ================================================
let currentUser = null;
let currentSubject = "";
let questions = [];
let currentQuestionIndex = 0;
let answers = {};
let examTimerInterval = null;
let timeLeft = 1800;
let lastResultEntry = null;
let selectedPlan = "max";
let flashcards = [];
let flashIndex = 0;
let flashFlipped = false;
let studyTotalSecs = 0, studyMaxSecs = 0, studyRunning = false, studyInterval = null;

// ================================================
// SUPABASE BACKEND INTEGRATION
// ================================================
const SUPABASE_URL      = "https://vowdpkmdqgqwmguuzdgy.supabase.co";
const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZvd2Rwa21kcWdxd21ndXV6ZGd5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODA3NTEyNjcsImV4cCI6MjA5NjMyNzI2N30.cu0Njwa2PgBnQ2syESMyVPQ2oW2VFJz4aE7kmmlYBR4";

// ================================================
// PAYOUT INTEGRATION
// ================================================
const PAYOUT_FUNCTION_URL = "https://vowdpkmdqgqwmguuzdgy.supabase.co/functions/v1/process-withdrawal";

async function callPayoutFunction(wEntry) {
  try {
    const res = await fetch(PAYOUT_FUNCTION_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + SUPABASE_ANON_KEY,
      },
      body: JSON.stringify({
        withdrawalId: wEntry.id,
        userId:       wEntry.userId,
        amount:       wEntry.amount,
        bankName:     wEntry.bankName,
        acctNum:      wEntry.acctNum,
        acctName:     wEntry.acctName,
      }),
    });
    const result = await res.json();
    if (result.success) {
      showToast(result.status === "success"
        ? "✅ Payment sent to your bank!"
        : "⏳ Transfer initiated — arrives within minutes.", "success");
      addNotification("payment", `Withdrawal of ₦${wEntry.amount.toLocaleString()} processed.`);
    } else {
      // Refund wallet if payout failed
      addWalletTx(wEntry.userId, "credit", wEntry.amount, "Withdrawal refund — transfer failed");
      updateWalletBalance();
      showToast("❌ Payout failed: " + (result.error || "Unknown error"), "warn");
    }
  } catch (e) {
    console.warn("Payout function error:", e);
    showToast("⚠️ Could not reach payout service. Request is saved — admin will process it.", "warn");
  }
}

const sb = (() => {
  const h = { "Content-Type": "application/json", "apikey": SUPABASE_ANON_KEY, "Authorization": "Bearer " + SUPABASE_ANON_KEY };
  const base = SUPABASE_URL + "/rest/v1";

  const q = async (table, params = {}) => {
    const url = new URL(`${base}/${table}`);
    if (params.select)  url.searchParams.set("select", params.select);
    if (params.filter) Object.entries(params.filter).forEach(([k,v]) => url.searchParams.set(k, v));
    if (params.order)  url.searchParams.set("order", params.order);
    if (params.limit)  url.searchParams.set("limit", params.limit);
    const r = await fetch(url, { headers: h });
    return r.ok ? r.json() : [];
  };

  const ins = async (table, data) => {
    const r = await fetch(`${base}/${table}`, {
      method: "POST", headers: { ...h, "Prefer": "return=representation" },
      body: JSON.stringify(data)
    });
    const j = await r.json();
    return Array.isArray(j) ? j[0] : j;
  };

  const upd = async (table, filter, data) => {
    const url = new URL(`${base}/${table}`);
    Object.entries(filter).forEach(([k,v]) => url.searchParams.set(k, `eq.${v}`));
    const r = await fetch(url, {
      method: "PATCH", headers: { ...h, "Prefer": "return=representation" },
      body: JSON.stringify(data)
    });
    return r.ok ? r.json() : null;
  };

  const del = async (table, filter) => {
    const url = new URL(`${base}/${table}`);
    Object.entries(filter).forEach(([k,v]) => url.searchParams.set(k, `eq.${v}`));
    return fetch(url, { method: "DELETE", headers: h });
  };

  return { query: q, insert: ins, update: upd, delete: del };
})();

// Connected when URL has real project ID (not placeholder)
const USE_SUPABASE = SUPABASE_URL.includes("supabase.co") && !SUPABASE_URL.includes("YOUR_PROJECT");

// ================================================
// HYBRID STORAGE — Supabase when connected, localStorage fallback
// ================================================
const getUsers       = () => JSON.parse(localStorage.getItem("ef_users")      || "[]");
const getResults     = () => JSON.parse(localStorage.getItem("ef_results")    || "[]");
const getWalletTxs   = () => JSON.parse(localStorage.getItem("ef_wallet_txs") || "[]");
const getReferrals   = () => JSON.parse(localStorage.getItem("ef_referrals")  || "[]");
const saveUsers      = d => localStorage.setItem("ef_users",      JSON.stringify(d));
const saveResults    = d => localStorage.setItem("ef_results",    JSON.stringify(d));
const saveWalletTxs  = d => localStorage.setItem("ef_wallet_txs", JSON.stringify(d));
const saveReferrals  = d => localStorage.setItem("ef_referrals",  JSON.stringify(d));

// Mirror to Supabase whenever we save (fire-and-forget)
async function sbSaveUser(user) {
  if (!USE_SUPABASE) return;
  try {
    const existing = await sb.query("users", { filter: { id: `eq.${user.id}` } });
    if (existing && existing.length > 0) {
      await sb.update("users", { id: user.id }, {
        username: user.username, email: user.email,
        plan: user.plan, wallet: user.wallet,
        referral_code: user.referralCode, referred_by: user.referredBy || null
      });
    } else {
      await sb.insert("users", {
        id: user.id, username: user.username, email: user.email,
        plan: user.plan || "free", wallet: user.wallet || 0,
        referral_code: user.referralCode, referred_by: user.referredBy || null
      });
    }
  } catch(e) { console.warn("Supabase sync error:", e); }
}

async function sbSaveResult(result) {
  if (!USE_SUPABASE) return;
  try {
    await sb.insert("results", {
      id: result.id, user_id: result.userId,
      subject: result.subject, subject_name: result.subjectName,
      score: result.score, total: result.total,
      percent: result.percent, grade: result.grade,
      answers: result.answers, questions: result.questions
    });
  } catch(e) { console.warn("Supabase result sync error:", e); }
}

async function sbSavePayment(data) {
  if (!USE_SUPABASE) return;
  try { await sb.insert("payments", data); } catch(e) { console.warn("Supabase payment error:", e); }
}

async function sbSaveWithdrawal(data) {
  if (!USE_SUPABASE) return;
  try { await sb.insert("withdrawals", data); } catch(e) { console.warn("Supabase withdrawal error:", e); }
}

async function sbSaveReferral(data) {
  if (!USE_SUPABASE) return;
  try { await sb.insert("referrals", data); } catch(e) { console.warn("Supabase referral error:", e); }
}

async function sbSaveWalletTx(data) {
  if (!USE_SUPABASE) return;
  try { await sb.insert("wallet_transactions", data); } catch(e) { console.warn("Supabase wallet tx error:", e); }
}

// Cross-device login: try Supabase first, fall back to localStorage
async function findUserByCredentials(userInput, pass) {
  if (USE_SUPABASE) {
    try {
      const byEmail = await sb.query("users", { filter: { email: `eq.${userInput.toLowerCase()}` } });
      if (byEmail && byEmail.length > 0) {
        // Supabase user found — merge into localStorage for offline use
        const sbUser = byEmail[0];
        const users = getUsers();
        const idx = users.findIndex(u => u.id === sbUser.id);
        const merged = { ...sbUser, id: sbUser.id, username: sbUser.username, email: sbUser.email, plan: sbUser.plan, wallet: sbUser.wallet, referralCode: sbUser.referral_code, password: pass };
        if (idx >= 0) users[idx] = { ...users[idx], ...merged };
        else users.push(merged);
        saveUsers(users);
        return merged;
      }
      // Try by username
      const byName = await sb.query("users", { filter: { username: `eq.${userInput}` } });
      if (byName && byName.length > 0) {
        const sbUser = byName[0];
        const users = getUsers();
        const idx = users.findIndex(u => u.id === sbUser.id);
        const merged = { ...sbUser, id: sbUser.id, username: sbUser.username, email: sbUser.email, plan: sbUser.plan, wallet: sbUser.wallet, referralCode: sbUser.referral_code, password: pass };
        if (idx >= 0) users[idx] = { ...users[idx], ...merged };
        else users.push(merged);
        saveUsers(users);
        return merged;
      }
    } catch(e) { console.warn("Supabase login error, falling back:", e); }
  }
  // localStorage fallback
  const users = getUsers();
  return users.find(u =>
    (u.email?.toLowerCase() === userInput.toLowerCase() || u.username?.toLowerCase() === userInput.toLowerCase())
    && u.password === pass
  ) || null;
}

// ================================================
// DOM REFS
// ================================================
const landingPage   = document.getElementById("landingPage");
const loginPage     = document.getElementById("loginPage");
const signupPage    = document.getElementById("signupPage");
const dashboard     = document.getElementById("dashboard");
const examScreen    = document.getElementById("examScreen");
const resultPage    = document.getElementById("resultPage");
const loadingScreen = document.getElementById("loadingScreen");

// ================================================
// SCREEN MANAGEMENT — bulletproof
// ================================================

const PAGE_DISPLAY = {
  landingPage:   "block",
  loginPage:     "flex",
  signupPage:    "flex",
  dashboard:     "flex",
  examScreen:    "flex",
  resultPage:    "flex",
  // loadingScreen: "flex"
};

function hideAll() {
  Object.keys(PAGE_DISPLAY).forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = "none";
  });
}

function showScreen(elOrId, push) {
  if (push === undefined) push = true;
  hideAll();
  var id, el;
  if (typeof elOrId === "string") { id = elOrId; el = document.getElementById(id); }
  else { el = elOrId; id = el ? el.id : ""; }
  if (!el) return;
  el.style.display = PAGE_DISPLAY[id] || "block";
  if (id === "dashboard") updateDashboard();
  if (push) {
    var nameMap = { landingPage:"landing", loginPage:"login", signupPage:"signup", dashboard:"dashboard", examScreen:"exam", resultPage:"result" };
    var name = nameMap[id] || "landing";
    history.pushState({ screen: name }, "", "#" + name);
  }
}

function hideLoadingScreen() {
  var ls = document.getElementById("loadingScreen");
  if (ls) { ls.style.display = "none"; ls.style.pointerEvents = "none"; }
}
function showLoadingScreen() {
  var ls = document.getElementById("loadingScreen");
  if (ls) { ls.style.display = "flex"; ls.style.pointerEvents = "all"; }
}

function showLoading(nextFn) {
  hideAll();
  showLoadingScreen();
  var fill = document.getElementById("loadFill");
  if (fill) { fill.style.width = "0%"; setTimeout(function(){ fill.style.width = "90%"; }, 40); }
  setTimeout(function() {
    if (fill) fill.style.width = "100%";
    setTimeout(function() {
      hideLoadingScreen();
      if (typeof nextFn === "function") nextFn();
      else showScreen(nextFn);
    }, 200);
  }, 650);
}

window.addEventListener("popstate", function(e) {
  // Never interfere with Google OAuth flow
  if (window.__oauthInProgress) return;
  const s = e.state && e.state.screen;
  if (s === "oauth") return; // intermediate OAuth state — ignore
  if (!s || s === "landing") { showScreen("landingPage", false); return; }
  if (!currentUser) {
    const saved = sessionStorage.getItem("ef_user");
    if (saved) { try { currentUser = JSON.parse(saved); } catch(e2) {} }
    if (!currentUser) { showScreen("loginPage", false); return; }
  }
  const map = { login:"loginPage", signup:"signupPage", dashboard:"dashboard", exam:"examScreen", result:"resultPage" };
  const screenId = map[s] || "dashboard";
  showScreen(screenId, false);
  if (screenId === "dashboard") {
    setUserUI();
    const savedView = sessionStorage.getItem("ef_screen");
    if (savedView && savedView !== "dashboard") switchView(savedView);
    else updateDashboard();
  }
});

// ================================================
// APP INIT
// ================================================
(function() {
  var ls = document.getElementById("loadingScreen");
  if (ls) { ls.style.display = "flex"; ls.style.pointerEvents = "all"; }
  hideAll();
  var fill = document.getElementById("loadFill");
  if (fill) { fill.style.width = "0%"; setTimeout(function(){ fill.style.width = "100%"; }, 60); }

  // Check for Google OAuth callback FIRST — before any setTimeout
  var hash = window.location.hash || "";
  if (hash.includes("access_token")) {
    // OAuth callback is handled by checkOAuthCallback() below
    // Just keep the loading screen visible — callback will take over
    return;
  }

  setTimeout(function() {
    var ls2 = document.getElementById("loadingScreen");
    if (ls2) { ls2.style.display = "none"; ls2.style.pointerEvents = "none"; }

    // Check for saved session (page reload persistence)
    var savedUser = sessionStorage.getItem("ef_user");
    var savedScreen = sessionStorage.getItem("ef_screen") || "dashboard";
    if (savedUser) {
      try {
        currentUser = JSON.parse(savedUser);
        var users = JSON.parse(localStorage.getItem("ef_users") || "[]");
        var fresh = users.find(function(u){ return u.id === currentUser.id; });
        if (fresh) currentUser.wallet = fresh.wallet || 0;
        var screenMap = { dashboard:"dashboard", exam:"examScreen", result:"resultPage", wallet:"dashboard", overview:"dashboard" };
        var targetScreen = screenMap[savedScreen] || "dashboard";
        showScreen(targetScreen, false);
        history.replaceState({ screen: savedScreen }, "", "#" + savedScreen);
        setUserUI();
        renderNotifications();
        if (savedScreen === "wallet") setTimeout(function(){ switchView("wallet"); }, 100);
        else updateDashboard();
        return;
      } catch(e) { sessionStorage.clear(); }
    }

    // Default — landing page
    showScreen("landingPage", false);
    history.replaceState({ screen: "landing" }, "", "#landing");
  }, 800);

  initNavScrollEffect();
})();

function initNavScrollEffect() {
  const nav = document.getElementById("mainNav");
  if (!nav) return;
  window.addEventListener("scroll", () => nav.classList.toggle("scrolled", window.scrollY > 20));
}

// ================================================
// LANDING BUTTONS
// ================================================
["navLogin","drawerLogin"].forEach(id => {
  const el = document.getElementById(id);
  if (el) el.onclick = () => { closeDrawer(); showScreen("loginPage"); };
});
["navSignup","drawerSignup","heroSignup","subjCta","howCta","freeCta"].forEach(id => {
  const el = document.getElementById(id);
  if (el) el.onclick = () => { closeDrawer(); showScreen("signupPage"); };
});
["proCta","vipCta"].forEach(id => {
  const el = document.getElementById(id);
  if (el) el.onclick = () => { closeDrawer(); showScreen("signupPage"); };
});

// HAMBURGER
const hamburger = document.getElementById("hamburger");
const mobileDrawer = document.getElementById("mobileDrawer");
const drawerOverlay = document.getElementById("drawerOverlay");
if (hamburger) hamburger.onclick = openDrawer;
function openDrawer() { mobileDrawer?.classList.add("open"); drawerOverlay?.classList.add("show"); document.body.style.overflow = "hidden"; }
function closeDrawer() { mobileDrawer?.classList.remove("open"); drawerOverlay?.classList.remove("show"); document.body.style.overflow = ""; }
window.closeDrawer = closeDrawer;

// ================================================
// AUTH — OTP EMAIL VERIFICATION + GOOGLE LOGIN
// ================================================

// ---- Session persistence: reload stays on same page ----
function saveSession(screenName) {
  if (!currentUser) return;
  sessionStorage.setItem("ef_user", JSON.stringify(currentUser));
  sessionStorage.setItem("ef_screen", screenName || "dashboard");
}
function clearSession() {
  sessionStorage.removeItem("ef_user");
  sessionStorage.removeItem("ef_screen");
}

let pendingSignup = null;
let otpCode = null;
let otpExpiry = null;
let resendCountdown = null;

function generateOTP() { return Math.floor(100000 + Math.random() * 900000).toString(); }

// Real OTP via Supabase Auth REST endpoint
async function sendOTPEmail(email) {
  if (USE_SUPABASE) {
    try {
      const res = await fetch(`${SUPABASE_URL}/auth/v1/otp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": SUPABASE_ANON_KEY,
          "Authorization": "Bearer " + SUPABASE_ANON_KEY
        },
        body: JSON.stringify({ email: email, create_user: true })
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        showToast("Code sent to " + email + " — check inbox & spam!", "success");
        return "supabase";
      }
      if (res.status === 422) {
        showToast("Code already sent to " + email + " — check inbox & spam!", "success");
        return "supabase";
      }
      console.warn("Supabase OTP error:", res.status, body);
    } catch(e) { console.warn("Supabase OTP network error:", e); }
  }
  // Demo fallback
  showToast("Demo OTP: " + otpCode + " (copy this)", "info");
  console.log("OTP for", email, "->", otpCode);
  return "demo";
}

// Verify OTP — Supabase or local demo code
async function verifyOTPCode(email, entered) {
  if (USE_SUPABASE) {
    try {
      const res = await fetch(`${SUPABASE_URL}/auth/v1/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "apikey": SUPABASE_ANON_KEY },
        body: JSON.stringify({ email, token: entered, type: "email" })
      });
      if (res.ok) return true;
      const err = await res.json();
      // Wrong token
      if (err.error_code === "otp_expired") return null;
      if (err.message?.toLowerCase().includes("invalid")) return false;
    } catch(e) { console.warn("Supabase verify:", e); }
  }
  // Demo fallback
  if (!otpCode) return false;
  if (Date.now() > otpExpiry) return null;
  return entered === otpCode;
}

// STEP 1 — Validate form and send OTP
document.getElementById("signupBtn").onclick = async () => {
  const username = document.getElementById("signupUser").value.trim();
  const email    = document.getElementById("signupEmail").value.trim().toLowerCase();
  const pass     = document.getElementById("signupPass").value;
  const confirm  = document.getElementById("signupConfirm").value;
  const refCode  = document.getElementById("signupRef").value.trim().toUpperCase();

  if (!username || !email || !pass || !confirm) return showToast("All fields are required", "warn");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return showToast("Invalid email address", "warn");
  if (pass.length < 6) return showToast("Password must be at least 6 characters", "warn");
  if (pass !== confirm) return showToast("Passwords do not match", "warn");

  const users = getUsers();
  if (users.find(u => u.email?.toLowerCase() === email)) return showToast("Email already registered", "warn");
  if (users.find(u => u.username?.toLowerCase() === username.toLowerCase())) return showToast("Username taken", "warn");

  const btn = document.getElementById("signupBtn");
  btn.disabled = true;
  btn.innerHTML = 'Sending code… <i class="ti ti-loader ti-spin"></i>';

  otpCode = generateOTP();
  otpExpiry = Date.now() + 10 * 60 * 1000;
  pendingSignup = { username, email, pass, refCode };

  await sendOTPEmail(email);

  btn.disabled = false;
  btn.innerHTML = 'Send Verification Code <i class="ti ti-mail-forward"></i>';

  // Switch to OTP step
  const s1 = document.getElementById("signupStep1");
  const s2 = document.getElementById("signupStep2");
  if (s1) s1.style.display = "none";
  if (s2) s2.style.display = "block";
  const lbl = document.getElementById("otpSentTo");
  if (lbl) lbl.textContent = `A 6-digit code was sent to ${email}. Enter it below.`;

  const boxes = document.querySelectorAll(".otp-box");
  if (boxes[0]) boxes[0].focus();
  startResendTimer();
};

// OTP box auto-advance
document.querySelectorAll(".otp-box").forEach((box, i, all) => {
  box.addEventListener("input", e => {
    const v = e.target.value.replace(/\D/g,"");
    e.target.value = v.slice(-1);
    if (v && i < all.length - 1) all[i+1].focus();
  });
  box.addEventListener("keydown", e => {
    if (e.key === "Backspace" && !box.value && i > 0) all[i-1].focus();
  });
  box.addEventListener("paste", e => {
    e.preventDefault();
    const paste = (e.clipboardData || window.clipboardData).getData("text").replace(/\D/g,"");
    all.forEach((b, j) => { b.value = paste[j] || ""; });
    const last = Math.min(paste.length, all.length) - 1;
    if (all[last]) all[last].focus();
  });
});

// STEP 2 — Verify OTP and create account
document.getElementById("verifyOtpBtn").onclick = async () => {
  if (!pendingSignup) return showToast("Session expired. Please start again.", "warn");
  const entered = Array.from(document.querySelectorAll(".otp-box")).map(b => b.value).join("");
  if (entered.length < 6) return showToast("Enter the full 6-digit code", "warn");

  const btn = document.getElementById("verifyOtpBtn");
  btn.disabled = true;
  btn.innerHTML = 'Verifying… <i class="ti ti-loader ti-spin"></i>';

  const ok = await verifyOTPCode(pendingSignup.email, entered);
  btn.disabled = false;
  btn.innerHTML = 'Verify & Create Account <i class="ti ti-check"></i>';

  if (ok === null) { showToast("Code expired. Please resend.", "warn"); return; }
  if (!ok) {
    document.querySelectorAll(".otp-box").forEach(b => b.classList.add("otp-error"));
    setTimeout(() => document.querySelectorAll(".otp-box").forEach(b => b.classList.remove("otp-error")), 700);
    return showToast("Incorrect code. Try again.", "warn");
  }

  const { username, email, pass, refCode } = pendingSignup;
  const uid = "U" + Date.now();
  const myRefCode = "EX" + Math.random().toString(36).substr(2,6).toUpperCase();
  const newUser = {
    id: uid, username, email, password: pass,
    plan: "free", planExpiry: null, avatar: null,
    wallet: 0, referralCode: myRefCode, emailVerified: true,
    joinDate: new Date().toLocaleDateString("en-NG")
  };
  const users = getUsers();
  users.push(newUser);
  saveUsers(users);

  if (refCode) {
    const referrer = users.find(u => u.referralCode === refCode);
    if (referrer && referrer.id !== uid) {
      referrer.wallet = (referrer.wallet || 0) + 500;
      saveUsers(users);
      const refs = getReferrals();
      refs.push({ referrerId: referrer.id, referredId: uid, referredName: username, date: new Date().toLocaleDateString("en-NG"), earned: 500 });
      saveReferrals(refs);
      addWalletTx(referrer.id, "credit", 500, "Referral bonus — " + username);
      sbSaveReferral({ referrer_id: referrer.id, referred_id: uid, referred_name: username, earned: 500 });
    }
  }

  currentUser = newUser;
  pendingSignup = null;
  otpCode = null;
  sbSaveUser(newUser);
  saveSession("dashboard");
  addNotification("system", `Welcome to Examify, ${username}! Your account is verified. 🎉`);
  showLoading(function(){ showScreen("dashboard"); setUserUI(); renderNotifications(); });
};

document.getElementById("resendOtpBtn").onclick = async () => {
  if (!pendingSignup) return;
  document.getElementById("resendOtpBtn").style.display = "none";
  otpCode = generateOTP();
  otpExpiry = Date.now() + 10 * 60 * 1000;
  await sendOTPEmail(pendingSignup.email);
  document.querySelectorAll(".otp-box").forEach(b => b.value = "");
  document.querySelector(".otp-box")?.focus();
  startResendTimer();
};

document.getElementById("otpBackBtn").onclick = () => {
  const s2 = document.getElementById("signupStep2");
  const s1 = document.getElementById("signupStep1");
  if (s2) s2.style.display = "none";
  if (s1) s1.style.display = "block";
  pendingSignup = null; otpCode = null;
};

function startResendTimer() {
  const btn   = document.getElementById("resendOtpBtn");
  const timer = document.getElementById("resendTimer");
  if (!btn || !timer) return;
  btn.style.display = "none";
  timer.style.display = "inline";
  let secs = 60;
  clearInterval(resendCountdown);
  resendCountdown = setInterval(() => {
    timer.textContent = `Resend in ${secs}s`;
    secs--;
    if (secs < 0) { clearInterval(resendCountdown); btn.style.display = "inline"; timer.style.display = "none"; }
  }, 1000);
}

// ================================================
// GOOGLE LOGIN — Supabase OAuth
// ================================================

// YOUR HOSTED DOMAIN — update this when you deploy
const SITE_URL = window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1"
  ? "http://localhost:" + (window.location.port || "5500")
  : window.location.origin;

async function handleGoogleAuth() {
  if (!USE_SUPABASE) {
    showToast("Supabase not connected.", "warn");
    return;
  }

  ["loginGoogleBtn","signupGoogleBtn"].forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      el.disabled = true;
      el.innerHTML = `<svg width="18" height="18" viewBox="0 0 18 18"><path fill="#4285F4" d="M17.64 9.2c0-.637-.057-1.251-.164-1.84H9v3.481h4.844a4.14 4.14 0 0 1-1.796 2.716v2.259h2.908c1.702-1.567 2.684-3.875 2.684-6.615z"/><path fill="#34A853" d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 0 0 9 18z"/><path fill="#FBBC05" d="M3.964 10.71A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.996 8.996 0 0 0 0 9c0 1.452.348 2.827.957 4.042l3.007-2.332z"/><path fill="#EA4335" d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 0 0 .957 4.958L3.964 6.29C4.672 4.163 6.656 3.58 9 3.58z"/></svg> Connecting…`;
    }
  });

  // redirect_to MUST exactly match what's in Google Console AND Supabase
  const redirectTo = SITE_URL;
  const oauthUrl = SUPABASE_URL + "/auth/v1/authorize"
    + "?provider=google"
    + "&redirect_to=" + encodeURIComponent(redirectTo);

  setTimeout(() => { window.location.href = oauthUrl; }, 300);
}

["loginGoogleBtn", "signupGoogleBtn"].forEach(id => {
  const el = document.getElementById(id);
  if (el) el.onclick = handleGoogleAuth;
});

// Handle Google OAuth redirect back (access_token in URL hash)
// This runs BEFORE APP INIT's setTimeout completes
(function checkOAuthCallback() {
  const hash = window.location.hash || "";
  if (!hash.includes("access_token")) return;

  const p = new URLSearchParams(hash.replace(/^#/, ""));
  const token = p.get("access_token");
  if (!token) return;

  // Set a flag BEFORE replaceState so popstate handler knows to ignore this
  window.__oauthInProgress = true;

  // Clean the URL — do NOT trigger popstate (use replaceState with a safe state)
  history.replaceState({ screen: "oauth" }, "", window.location.pathname);

  // Keep loading screen visible
  const ls = document.getElementById("loadingScreen");
  if (ls) { ls.style.display = "flex"; ls.style.pointerEvents = "all"; }

  fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { "Authorization": "Bearer " + token, "apikey": SUPABASE_ANON_KEY }
  })
  .then(r => r.json())
  .then(data => {
    if (!data.email) throw new Error("No email returned from Google");

    const users = getUsers();
    let user = users.find(u => u.email === data.email);

    if (!user) {
      const rc = "EX" + Math.random().toString(36).substr(2,6).toUpperCase();
      const name = data.user_metadata?.full_name || data.user_metadata?.name || data.email.split("@")[0];
      user = {
        id: data.id || ("G" + Date.now()),
        username: name, email: data.email, password: "",
        plan: "free", wallet: 0, referralCode: rc,
        emailVerified: true, googleAuth: true,
        avatar: data.user_metadata?.avatar_url || null,
        joinDate: new Date().toLocaleDateString("en-NG")
      };
      users.push(user);
      saveUsers(users);
      sbSaveUser(user);
    } else {
      if (data.user_metadata?.avatar_url && !user.avatar) {
        const i = users.findIndex(u => u.id === user.id);
        if (i >= 0) { users[i].avatar = data.user_metadata.avatar_url; saveUsers(users); }
        user.avatar = data.user_metadata.avatar_url;
      }
    }

    currentUser = user;
    saveSession("dashboard");
    window.__oauthInProgress = false;

    if (ls) { ls.style.display = "none"; ls.style.pointerEvents = "none"; }

    // Go straight to dashboard
    history.replaceState({ screen: "dashboard" }, "", "#dashboard");
    showScreen("dashboard");
    setUserUI();
    updateDashboard();
    renderNotifications();
    switchView("overview");
    addNotification("system", `Welcome${user.username ? ", " + user.username : ""}! Signed in with Google. 🎉`);
    showToast("Signed in with Google! Welcome " + user.username + " 👋", "success");
  })
  .catch(e => {
    console.error("Google OAuth error:", e);
    window.__oauthInProgress = false;
    if (ls) { ls.style.display = "none"; ls.style.pointerEvents = "none"; }
    showScreen("loginPage");
    showToast("Google sign-in failed. Please try again.", "warn");
  });
})();

// Login
document.getElementById("loginBtn").onclick = async () => {
  const userInput = document.getElementById("loginUser").value.trim();
  const pass      = document.getElementById("loginPass").value;
  if (!userInput || !pass) return showToast("Please fill in all fields", "warn");
  const btn = document.getElementById("loginBtn");
  btn.disabled = true;
  btn.innerHTML = 'Signing in… <i class="ti ti-loader ti-spin"></i>';
  const found = await findUserByCredentials(userInput, pass);
  btn.disabled = false;
  btn.innerHTML = 'Sign In <i class="ti ti-arrow-right"></i>';
  if (!found) return showToast("Incorrect username or password", "warn");
  currentUser = found;
  saveSession("dashboard");
  showLoading(function(){ showScreen("dashboard"); setUserUI(); renderNotifications(); });
};

// Eye toggles
["loginEye","signupEye"].forEach(id => {
  const btn = document.getElementById(id);
  if (!btn) return;
  btn.onclick = () => {
    const inp = btn.previousElementSibling;
    inp.type = inp.type === "password" ? "text" : "password";
    btn.querySelector("i").className = inp.type === "password" ? "ti ti-eye" : "ti ti-eye-off";
  };
});

// Back buttons
document.getElementById("loginBack").onclick  = e => { e.preventDefault(); showScreen("landingPage"); };
document.getElementById("signupBack").onclick = e => { e.preventDefault(); showScreen("landingPage"); };
document.getElementById("goSignup").onclick   = e => { e.preventDefault(); showScreen("signupPage"); };
document.getElementById("goLogin").onclick    = e => { e.preventDefault(); showScreen("loginPage"); };

// Logout
document.getElementById("logoutBtn").onclick = logout;
function logout() {
  currentUser = null;
  questions = [];
  clearSession();
  showScreen("landingPage");
  history.replaceState({ screen: "landing" }, "", "#landing");
}

// ================================================
// USER UI
// ================================================
function setUserUI() {
  if (!currentUser) return;
  const initials = currentUser.username.slice(0,2).toUpperCase();
  const setAvatar = (el) => {
    if (!el) return;
    if (currentUser.avatar) { el.innerHTML = `<img src="${currentUser.avatar}" alt="avatar">`; }
    else { el.textContent = initials; el.style.background = avatarColor(currentUser.id); }
  };
  [document.getElementById("userAvatarSm"), document.getElementById("umAvatar"), document.getElementById("profilePicAvatar")].forEach(setAvatar);
  const elMap = { "userNameSm": currentUser.username, "umName": currentUser.username, "umEmail": currentUser.email, "profilePicName": currentUser.username };
  Object.entries(elMap).forEach(([id, val]) => { const el = document.getElementById(id); if (el) el.textContent = val; });
  const planEl = document.getElementById("umPlan");
  if (planEl) planEl.innerHTML = `<i class="ti ti-bolt"></i> ${planLabel(currentUser.plan)}`;
  const profilePicPlan = document.getElementById("profilePicPlan");
  if (profilePicPlan) profilePicPlan.textContent = planLabel(currentUser.plan);
  // Settings fields
  const sName = document.getElementById("settingsName");
  const sEmail = document.getElementById("settingsEmail");
  if (sName) sName.value = currentUser.username;
  if (sEmail) sEmail.value = currentUser.email;
  // Show admin link if admin user
  const adminNav = document.getElementById("adminNavSection");
  if (adminNav) adminNav.style.display = (currentUser.username === "admin" || currentUser.isAdmin) ? "block" : "none";
  // Store Supabase URL for admin dashboard check
  localStorage.setItem("ef_sb_url", SUPABASE_URL);
  updateSubInfo();
  updateWalletBalance();
  updateReferralUI();
  updateSidebarUpgrade();
}

function avatarColor(id) {
  const colors = ["#16a34a","#2563eb","#7c3aed","#d97706","#dc2626","#0891b2"];
  let h = 0; for (let c of (id||"")) h += c.charCodeAt(0);
  return colors[h % colors.length];
}

function planLabel(plan) {
  return { free: "Free Plan", pro: "Pro Plan", max: "Max Plan", vip: "VIP Plan" }[plan] || "Free Plan";
}

function updateSubInfo() {
  const el = document.getElementById("subInfo");
  if (!el || !currentUser) return;
  el.innerHTML = `<div class="plan-name">${planLabel(currentUser.plan)}</div><div class="plan-sub">${currentUser.plan === "free" ? "Upgrade to unlock more features" : "Active subscription"}</div>`;
  const sidebarUpgrade = document.getElementById("sidebarUpgrade");
  if (sidebarUpgrade) sidebarUpgrade.style.display = currentUser.plan === "free" ? "block" : "none";
}

function updateSidebarUpgrade() {
  const el = document.getElementById("sidebarUpgrade");
  if (el) el.style.display = currentUser?.plan === "free" ? "block" : "none";
}

// ================================================
// GREETING
// ================================================
function updateGreeting() {
  const h = new Date().getHours();
  const gr = h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
  const title = document.getElementById("greetingTitle");
  const sub   = document.getElementById("greetingSub");
  if (title) title.textContent = `${gr}, ${currentUser?.username || "there"}! 👋`;
  if (sub) {
    const results = getResults().filter(r => r.userId === currentUser?.id);
    sub.textContent = results.length ? `You've taken ${results.length} exam${results.length !== 1 ? "s" : ""}. Keep it up!` : "Ready to start your first exam?";
  }
}

// ================================================
// SIDEBAR NAVIGATION
// ================================================
document.querySelectorAll(".snav-item").forEach(btn => {
  btn.addEventListener("click", function() {
    const view = this.dataset.view;
    switchView(view);
    closeMobileSidebar();
  });
});
window.switchView = function(view) {
  document.querySelectorAll(".snav-item").forEach(b => b.classList.toggle("active", b.dataset.view === view));
  document.querySelectorAll(".view").forEach(v => { v.style.display = "none"; v.classList.remove("active"); });
  const target = document.getElementById("view-" + view);
  if (target) { target.style.display = "flex"; target.classList.add("active"); }
  const titles = { overview: "Overview", exams: "Exams", courses: "Study Materials", results: "My Results", flashcards: "Flashcards", leaderboard: "Leaderboard", referral: "Refer & Earn", wallet: "Wallet", settings: "Settings" };
  const topbarTitle = document.getElementById("topbarTitle");
  if (topbarTitle) topbarTitle.textContent = titles[view] || "Dashboard";
  if (view === "overview") updateDashboard();
  if (view === "results") renderAllResults();
  if (view === "leaderboard") renderLeaderboard();
  if (view === "flashcards") renderFlashcardPicker();
  if (view === "courses") renderCourses();
  if (view === "exams") renderExamGrid();
  if (view === "wallet") updateWalletBalance();
  if (view === "settings") { setUserUI(); }
  // Save which view we're on so page reload stays here
  saveSession(view);
};

document.getElementById("menuToggle").onclick = () => {
  document.getElementById("sidebar")?.classList.add("open");
  document.getElementById("sidebarOverlay")?.classList.add("show");
  document.body.style.overflow = "hidden";
};
document.getElementById("sidebarOverlay").onclick = closeMobileSidebar;
function closeMobileSidebar() {
  document.getElementById("sidebar")?.classList.remove("open");
  document.getElementById("sidebarOverlay")?.classList.remove("show");
  document.body.style.overflow = "";
}

// User menu toggle
window.toggleUserMenu = function() { document.getElementById("userMenu")?.classList.toggle("hidden"); };
document.addEventListener("click", e => {
  const menu = document.getElementById("userMenu");
  const chip = document.getElementById("userChip");
  if (menu && chip && !menu.contains(e.target) && !chip.contains(e.target)) menu.classList.add("hidden");
});

// ================================================
// DASHBOARD
// ================================================
function updateDashboard() {
  if (!currentUser) return;
  updateGreeting();
  updateDashboardStats();
  renderQuickSubjects();
  renderProgressBars();
}

function updateDashboardStats() {
  const results = getResults().filter(r => r.userId === currentUser?.id);
  const taken = results.length;
  const avg = taken ? Math.round(results.reduce((a, r) => a + r.percent, 0) / taken) : 0;
  const best = taken ? results.reduce((a, b) => b.percent > a.percent ? b : a) : null;

  setText("statExamsTaken", taken);
  setText("statAvgScore", avg + "%");
  setText("statBestGrade", best ? best.grade : "—");
  setText("statTimeSpent", (taken * 0.5).toFixed(1) + "h");
  renderRecentResults(results);
}

function setText(id, val) { const el = document.getElementById(id); if (el) el.textContent = val; }

function renderRecentResults(results) {
  const el = document.getElementById("recentResultsList");
  if (!el) return;
  if (!results.length) { el.innerHTML = '<div class="empty-state"><i class="ti ti-file-off"></i><p>No exams taken yet. Start an exam to see your results here.</p></div>'; return; }
  const latest = [...results].reverse().slice(0, 5);
  el.innerHTML = latest.map(r => {
    const subj = SUBJECTS.find(s => s.key === r.subject);
    return `<div class="result-row">
      <div class="rr-avatar" style="background:${subj?.color || "#16a34a"}">${(subj?.emoji || r.subject.slice(0,2)).slice(0,2)}</div>
      <div class="rr-info"><div class="rr-name">${subj?.name || r.subject} Exam</div><div class="rr-sub">Score: ${r.score}/${r.total} · Grade: ${r.grade} · ${r.date}</div></div>
      <span class="rr-pill ${r.percent >= 50 ? "rr-pass" : "rr-fail"}">${r.percent >= 50 ? "Passed" : "Failed"}</span>
    </div>`;
  }).join("");
}

function renderProgressBars() {
  const list = document.getElementById("progressList");
  if (!list) return;
  const results = getResults().filter(r => r.userId === currentUser?.id);
  const subjKeys = [...new Set(results.map(r => r.subject))].slice(0, 5);
  if (!subjKeys.length) { list.innerHTML = '<p style="font-size:0.82rem;color:var(--ink-faint)">No results yet</p>'; return; }
  const colors = ["green-fill", "blue-fill", "gold-fill", "green-fill", "blue-fill"];
  list.innerHTML = subjKeys.map((key, i) => {
    const subj = SUBJECTS.find(s => s.key === key);
    const subjResults = results.filter(r => r.subject === key);
    const avg = Math.round(subjResults.reduce((a, r) => a + r.percent, 0) / subjResults.length);
    return `<div class="prog-row">
      <div class="prog-label"><span>${subj?.name || key}</span><span>${avg}%</span></div>
      <div class="prog-track"><div class="prog-fill ${colors[i % colors.length]}" style="width:${avg}%"></div></div>
    </div>`;
  }).join("");
}

function renderQuickSubjects() {
  const el = document.getElementById("quickSubjects");
  if (!el) return;
  const featured = SUBJECTS.slice(0, 8);
  el.innerHTML = featured.map(s =>
    `<div class="qs-item" onclick="startExam('${s.key}')">
      <div class="qs-icon" style="background:${s.color}22;color:${s.color}">${s.emoji}</div>
      <span>${s.name}</span>
    </div>`
  ).join("");
}

// ================================================
// EXAM GRID
// ================================================
function renderExamGrid() {
  const grid = document.getElementById("examGrid");
  if (!grid) return;
  const results = getResults().filter(r => r.userId === currentUser?.id);
  const takenSubjects = new Set(results.map(r => r.subject));
  grid.innerHTML = SUBJECTS.map(s => {
    const taken = takenSubjects.has(s.key);
    const myResult = results.filter(r => r.subject === s.key);
    const bestScore = myResult.length ? Math.max(...myResult.map(r => r.percent)) : null;
    return `<div class="exam-card" data-category="${s.category}" onclick="startExam('${s.key}')">
      ${taken ? `<div class="exam-taken-badge">Taken</div>` : ""}
      <div class="exam-card-icon">${s.emoji}</div>
      <div class="exam-card-name">${s.name}</div>
      <div class="exam-card-meta"><span><i class="ti ti-list-check"></i> ${s.qCount || 20} Questions</span><span><i class="ti ti-clock"></i> 30 min</span></div>
      ${bestScore !== null ? `<div style="font-size:0.78rem;color:var(--green);font-weight:700;margin-bottom:0.75rem">Best: ${bestScore}%</div>` : ""}
      <button class="exam-card-action">Start Exam →</button>
    </div>`;
  }).join("");

  // Filter logic
  document.querySelectorAll(".filter-btn").forEach(btn => {
    btn.addEventListener("click", function() {
      document.querySelectorAll(".filter-btn").forEach(b => b.classList.remove("active"));
      this.classList.add("active");
      const filter = this.dataset.filter;
      document.querySelectorAll(".exam-card").forEach(card => {
        card.style.display = (filter === "all" || card.dataset.category === filter) ? "" : "none";
      });
    });
  });
}

// ================================================
// START EXAM
// ================================================
window.startExam = function(subjectKey) {
  const data = EXAM_DATA[subjectKey];
  if (!data || !data.length) return showToast("Exam not available yet", "warn");

  const results = getResults().filter(r => r.userId === currentUser?.id && r.subject === subjectKey);
  const hasTaken = results.length > 0;
  const isPremium = currentUser?.plan !== "free";

  if (hasTaken && !isPremium) {
    openModal("retakeModal");
    return;
  }

  currentSubject = subjectKey;
  currentQuestionIndex = 0;
  answers = {};
  timeLeft = 1800;
  questions = JSON.parse(JSON.stringify(data)).sort(() => Math.random() - 0.5);

  const subj = SUBJECTS.find(s => s.key === subjectKey);
  const subjLabel = document.getElementById("examSubjectLabel");
  if (subjLabel) subjLabel.textContent = subj?.name || subjectKey;

  showLoading(() => {
    showScreen("examScreen");
    renderQuestion();
    startExamTimer();
    renderNavigator();
  });
};

// ================================================
// EXAM ENGINE
// ================================================
function renderQuestion() {
  const q = questions[currentQuestionIndex];
  if (!q) return;
  const qText  = document.getElementById("questionText");
  const optBox = document.getElementById("optionsBox");
  const qCount = document.getElementById("examQCount");
  const prog   = document.getElementById("qProgressFill");
  if (qText)  qText.textContent = `${currentQuestionIndex + 1}. ${q.q}`;
  if (qCount) qCount.textContent = `Q ${currentQuestionIndex + 1} / ${questions.length}`;
  if (prog)   prog.style.width = ((currentQuestionIndex + 1) / questions.length * 100) + "%";
  if (optBox) {
    optBox.innerHTML = q.options.map((opt, i) =>
      `<label><input type="radio" name="opt" value="${i}"> ${opt}</label>`
    ).join("");
    if (answers[currentQuestionIndex] !== undefined) {
      const radio = optBox.querySelector(`input[value="${answers[currentQuestionIndex]}"]`);
      if (radio) radio.checked = true;
    }
  }
}

function saveAnswer() {
  const sel = document.querySelector('input[name="opt"]:checked');
  if (sel) answers[currentQuestionIndex] = parseInt(sel.value);
}

window.nextQuestion = function() {
  saveAnswer();
  if (currentQuestionIndex < questions.length - 1) {
    currentQuestionIndex++;
    renderQuestion();
    updateNavigator();
  } else {
    confirmFinish();
  }
};

window.prevQuestion = function() {
  saveAnswer();
  if (currentQuestionIndex > 0) {
    currentQuestionIndex--;
    renderQuestion();
    updateNavigator();
  }
};

function renderNavigator() {
  const nav = document.getElementById("navigator");
  if (!nav) return;
  nav.innerHTML = questions.map((_, i) =>
    `<button onclick="jumpTo(${i})">${i + 1}</button>`
  ).join("");
  updateNavigator();
}

function updateNavigator() {
  document.querySelectorAll("#navigator button").forEach((btn, i) => {
    btn.classList.remove("active", "answered");
    if (answers[i] !== undefined) btn.classList.add("answered");
    if (i === currentQuestionIndex) btn.classList.add("active");
  });
}

window.jumpTo = function(i) {
  saveAnswer();
  currentQuestionIndex = i;
  renderQuestion();
  updateNavigator();
};

function startExamTimer() {
  clearInterval(examTimerInterval);
  examTimerInterval = setInterval(() => {
    if (timeLeft <= 0) { clearInterval(examTimerInterval); finishExam(); return; }
    const min = Math.floor(timeLeft / 60);
    const sec = timeLeft % 60;
    const timerEl = document.getElementById("timer");
    const timerChip = document.getElementById("examTimerChip");
    const warnEl   = document.getElementById("warningMsg");
    if (timerEl) timerEl.textContent = `${min}:${sec < 10 ? "0" + sec : sec}`;
    if (timerChip) timerChip.classList.toggle("warning", timeLeft <= 300);
    if (warnEl) warnEl.textContent = timeLeft <= 300 ? "⚠️ Less than 5 minutes remaining!" : "";
    timeLeft--;
  }, 1000);
}

window.confirmFinish = function() {
  const unanswered = questions.length - Object.keys(answers).length;
  const msg = document.getElementById("confirmMsg");
  if (msg) msg.textContent = unanswered > 0 ? `You have ${unanswered} unanswered question${unanswered !== 1 ? "s" : ""}. Submit anyway?` : "Are you sure you want to submit the exam?";
  openModal("confirmModal");
};

window.finishExam = function() {
  closeModal("confirmModal");
  clearInterval(examTimerInterval);
  saveAnswer();
  calculateResult();
  showScreen("resultPage");
};

function calculateResult() {
  let correct = 0;
  questions.forEach((q, i) => { if (answers[i] === q.correct) correct++; });
  const percent = Math.round((correct / questions.length) * 100);
  const grade = percent >= 90 ? "A" : percent >= 75 ? "B" : percent >= 60 ? "C" : percent >= 50 ? "D" : "F";
  const subj = SUBJECTS.find(s => s.key === currentSubject);
  lastResultEntry = {
    id: "R" + Date.now(), userId: currentUser?.id, subject: currentSubject,
    subjectName: subj?.name || currentSubject,
    score: correct, total: questions.length, percent, grade,
    date: new Date().toLocaleDateString("en-NG"),
    questions: JSON.parse(JSON.stringify(questions)),
    answers: JSON.parse(JSON.stringify(answers))
  };
  const results = getResults();
  results.push(lastResultEntry);
  saveResults(results);
  sbSaveResult(lastResultEntry);

  // Fire notification for exam result
  const gradeMsg = grade === "A" ? "Excellent! 🏆" : grade === "B" ? "Great job! 🎉" : grade === "F" ? "Keep practising 💪" : "Good effort!";
  addNotification("exam", `${subj?.name || currentSubject} result: ${percent}% (Grade ${grade}) — ${gradeMsg}`);

  // Render result page
  const circle = document.getElementById("resultGradeCircle");
  const gradeColors = { A: { bg: "#fef3c7", color: "#d97706" }, B: { bg: "#dcfce7", color: "#16a34a" }, C: { bg: "#dbeafe", color: "#2563eb" }, D: { bg: "#fce7f3", color: "#9d174d" }, F: { bg: "#fee2e2", color: "#dc2626" } };
  const gc = gradeColors[grade] || gradeColors.C;
  if (circle) { circle.style.background = gc.bg; circle.style.color = gc.color; circle.textContent = grade; }
  const title = document.getElementById("resultTitle");
  if (title) title.textContent = percent >= 50 ? "Well done! 🎉" : "Keep practising!";
  const details = document.getElementById("resultDetails");
  if (details) details.innerHTML = [
    { label: "Subject", value: subj?.name || currentSubject },
    { label: "Score", value: `${correct} / ${questions.length}` },
    { label: "Percentage", value: `${percent}%` },
    { label: "Grade", value: grade },
    { label: "Date", value: lastResultEntry.date }
  ].map(i => `<div class="rs-item"><div class="label">${i.label}</div><div class="value">${i.value}</div></div>`).join("");

  // Retake button
  const retakeBtn = document.getElementById("retakeBtn");
  if (retakeBtn) retakeBtn.onclick = () => {
    const isPremium = currentUser?.plan !== "free";
    if (!isPremium) { openModal("retakeModal"); return; }
    startExam(currentSubject);
  };

  // PDF download button — premium only
  const pdfBtn = document.getElementById("pdfDownloadBtn");
  if (pdfBtn) {
    if (currentUser?.plan !== "free") {
      pdfBtn.style.display = "inline-flex";
      pdfBtn.title = "";
    } else {
      pdfBtn.style.display = "inline-flex";
      pdfBtn.innerHTML = '<i class="ti ti-lock"></i> Download PDF <span class="premium-tag">Premium</span>';
    }
  }
}

// ================================================
// PDF RESULT DOWNLOAD — real printable PDF
// ================================================
window.downloadResultPDF = function() {
  if (!lastResultEntry) return;
  if (currentUser?.plan === "free") {
    showToast("Download is a premium feature. Upgrade to access it.", "warn");
    openUpgradeModal();
    return;
  }

  const r = lastResultEntry;
  const gradeColor = { A: "#16a34a", B: "#2563eb", C: "#d97706", D: "#9d174d", F: "#dc2626" }[r.grade] || "#374151";
  const passedColor = r.percent >= 50 ? "#16a34a" : "#dc2626";
  const passLabel   = r.percent >= 50 ? "PASSED" : "FAILED";

  const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<title>Examify Result — ${r.subjectName}</title>
<style>
  * { margin:0; padding:0; box-sizing:border-box; }
  body { font-family: 'Segoe UI', Arial, sans-serif; background:#fff; color:#1a1a1a; padding:40px; }
  .header { text-align:center; margin-bottom:32px; border-bottom:3px solid #16a34a; padding-bottom:20px; }
  .logo { font-size:28px; font-weight:800; color:#16a34a; letter-spacing:-0.03em; }
  .logo span { color:#1a1a1a; }
  .subtitle { font-size:13px; color:#717171; margin-top:4px; }
  .result-hero { text-align:center; margin:28px 0; }
  .grade-circle { width:110px; height:110px; border-radius:50%; display:inline-flex; align-items:center; justify-content:center; font-size:48px; font-weight:800; border:4px solid ${gradeColor}; color:${gradeColor}; margin-bottom:12px; }
  .score-big { font-size:36px; font-weight:800; color:#1a1a1a; }
  .pass-badge { display:inline-block; padding:6px 20px; border-radius:99px; background:${passedColor}; color:#fff; font-weight:700; font-size:14px; margin-top:8px; letter-spacing:0.05em; }
  .details { background:#f7f6f3; border-radius:12px; padding:24px; margin:24px 0; }
  .details h3 { font-size:13px; text-transform:uppercase; letter-spacing:0.06em; color:#717171; margin-bottom:16px; }
  .detail-row { display:flex; justify-content:space-between; align-items:center; padding:10px 0; border-bottom:1px solid #e8e6e1; }
  .detail-row:last-child { border-bottom:none; }
  .detail-label { font-size:14px; color:#717171; }
  .detail-value { font-size:15px; font-weight:600; color:#1a1a1a; }
  .footer { text-align:center; margin-top:32px; padding-top:20px; border-top:1px solid #e8e6e1; font-size:12px; color:#aaa; }
  .watermark { color:#16a34a; font-weight:700; }
  @media print { body { padding:20px; } }
</style>
</head>
<body>
  <div class="header">
    <div class="logo">exam<span>ify</span></div>
    <div class="subtitle">CBT Practice Platform — Official Result Certificate</div>
  </div>
  <div class="result-hero">
    <div class="grade-circle">${r.grade}</div><br>
    <div class="score-big">${r.percent}%</div>
    <br><span class="pass-badge">${passLabel}</span>
  </div>
  <div class="details">
    <h3>Result Details</h3>
    <div class="detail-row"><span class="detail-label">Student</span><span class="detail-value">${currentUser?.username || "—"}</span></div>
    <div class="detail-row"><span class="detail-label">Subject</span><span class="detail-value">${r.subjectName}</span></div>
    <div class="detail-row"><span class="detail-label">Score</span><span class="detail-value">${r.score} out of ${r.total}</span></div>
    <div class="detail-row"><span class="detail-label">Percentage</span><span class="detail-value">${r.percent}%</span></div>
    <div class="detail-row"><span class="detail-label">Grade</span><span class="detail-value" style="color:${gradeColor}; font-size:18px;">${r.grade}</span></div>
    <div class="detail-row"><span class="detail-label">Date</span><span class="detail-value">${r.date}</span></div>
  </div>
  <div class="footer">
    Generated by <span class="watermark">Examify</span> · examify.ng · ${new Date().toLocaleDateString("en-NG")}
  </div>
  <script>window.onload = function() { window.print(); setTimeout(()=>window.close(), 500); }<\/script>
</body></html>`;

  const w = window.open("", "_blank", "width=680,height=850");
  if (w) { w.document.write(html); w.document.close(); }
  showToast("Result PDF opened — use Print → Save as PDF", "success");
};

// ================================================
// ALL RESULTS VIEW
// ================================================
function renderAllResults() {
  const el = document.getElementById("allResultsList");
  if (!el) return;
  const results = getResults().filter(r => r.userId === currentUser?.id);
  if (!results.length) { el.innerHTML = '<div class="empty-state"><i class="ti ti-file-off"></i><p>No results yet. Take your first exam!</p></div>'; return; }
  el.innerHTML = [...results].reverse().map(r => {
    const subj = SUBJECTS.find(s => s.key === r.subject);
    return `<div class="all-result-row">
      <div><div class="arr-subject">${subj?.emoji || ""} ${subj?.name || r.subject}</div><div class="arr-meta">${r.date} · ${r.score}/${r.total} correct</div></div>
      <div class="arr-grade">${r.grade}</div>
      <div class="arr-percent">${r.percent}%</div>
      <span class="rr-pill ${r.percent >= 50 ? "rr-pass" : "rr-fail"}">${r.percent >= 50 ? "Passed" : "Failed"}</span>
    </div>`;
  }).join("");
}

// ================================================
// COURSES / STUDY MATERIALS
// ================================================
function renderCourses() {
  const grid = document.getElementById("coursesGrid");
  if (!grid) return;
  grid.innerHTML = SUBJECTS.map(s =>
    `<div class="course-card">
      <div class="course-card-img" style="background:${s.color}22;font-size:2.5rem;display:flex;align-items:center;justify-content:center">${s.emoji}</div>
      <div class="course-card-body">
        <div class="course-card-name">${s.name}</div>
        <div class="course-card-desc">${s.courseDesc}</div>
        <div class="course-card-footer">
          <button class="course-read-btn" onclick="openCourseReader('${s.key}')">Read Now →</button>
          <button class="btn-outline-sm" onclick="downloadCourse('${s.key}')"><i class="ti ti-download"></i> PDF</button>
        </div>
      </div>
    </div>`
  ).join("");
}

window.openCourseReader = function(key) {
  const subj = SUBJECTS.find(s => s.key === key);
  if (!subj) return;
  const existing = document.querySelector(".course-reader");
  if (existing) existing.remove();
  const reader = document.createElement("div");
  reader.className = "course-reader active";
  reader.innerHTML = `
    <div class="reader-topbar">
      <button class="btn-outline" onclick="this.closest('.course-reader').remove()"><i class="ti ti-arrow-left"></i> Back</button>
      <div class="reader-title">${subj.emoji} ${subj.name}</div>
      <button class="btn-outline-sm" onclick="downloadCourse('${key}')"><i class="ti ti-download"></i> Download PDF</button>
    </div>
    <div class="reader-body">${getCourseContent(key)}</div>`;
  document.body.appendChild(reader);
};

window.downloadCourse = function(key) {
  if (currentUser?.plan === "free") {
    showToast("Study material download is a premium feature. Upgrade to unlock.", "warn");
    openUpgradeModal();
    return;
  }
  const subj = SUBJECTS.find(s => s.key === key);
  const content = COURSE_CONTENT[key] || "<p>Study content for this subject is being updated.</p>";

  const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8">
<title>Examify Study Notes — ${subj?.name || key}</title>
<style>
  * { margin:0; padding:0; box-sizing:border-box; }
  body { font-family: 'Segoe UI', Arial, sans-serif; background:#fff; color:#1a1a1a; padding:40px; max-width:700px; margin:0 auto; }
  .header { text-align:center; margin-bottom:28px; border-bottom:3px solid #16a34a; padding-bottom:16px; }
  .logo { font-size:24px; font-weight:800; color:#16a34a; }
  .logo span { color:#1a1a1a; }
  .doc-title { font-size:22px; font-weight:700; margin:12px 0 4px; }
  .doc-sub { font-size:13px; color:#717171; }
  .content h2 { font-size:20px; font-weight:700; color:#1a1a1a; margin:24px 0 10px; padding-bottom:6px; border-bottom:2px solid #e8e6e1; }
  .content h3 { font-size:16px; font-weight:600; color:#16a34a; margin:18px 0 8px; }
  .content p { font-size:14px; line-height:1.8; color:#3d3d3d; margin-bottom:12px; }
  .footer { text-align:center; margin-top:32px; font-size:11px; color:#aaa; border-top:1px solid #e8e6e1; padding-top:12px; }
  @media print { body { padding:20px; } }
</style>
</head>
<body>
  <div class="header">
    <div class="logo">exam<span>ify</span></div>
    <div class="doc-title">${subj?.name || key} — Study Notes</div>
    <div class="doc-sub">Premium Study Material · examify.ng</div>
  </div>
  <div class="content">${content}</div>
  <div class="footer">Downloaded from Examify · examify.ng · ${new Date().toLocaleDateString("en-NG")}</div>
  <script>window.onload = function() { window.print(); setTimeout(()=>window.close(), 500); }<\/script>
</body></html>`;

  const w = window.open("", "_blank", "width=720,height=900");
  if (w) { w.document.write(html); w.document.close(); }
  showToast(`${subj?.name} notes opened — Save as PDF from print dialog`, "success");
};

function getCourseContent(key) {
  const subj = SUBJECTS.find(s => s.key === key);
  const content = COURSE_CONTENT[key];
  if (!content) return `<h2>${subj?.emoji} ${subj?.name}</h2><p>Study materials for ${subj?.name} are coming soon. Check back later!</p>`;
  return content;
}

// ================================================
// FLASHCARDS
// ================================================
function renderFlashcardPicker() {
  const picker = document.getElementById("flashcardPicker");
  if (!picker) return;
  picker.innerHTML = SUBJECTS.filter(s => FLASHCARD_DATA[s.key]?.length).map(s =>
    `<div class="fc-pick-btn" onclick="loadFlashcards('${s.key}')">
      <div class="fc-pick-icon">${s.emoji}</div>
      <div class="fc-pick-name">${s.name}</div>
      <div style="font-size:0.75rem;color:var(--ink-faint);margin-top:0.2rem">${FLASHCARD_DATA[s.key]?.length || 0} cards</div>
    </div>`
  ).join("");
}

window.loadFlashcards = function(key) {
  flashcards = FLASHCARD_DATA[key] || [];
  if (!flashcards.length) { showToast("No flashcards for this subject yet", "warn"); return; }
  flashIndex = 0; flashFlipped = false;
  document.getElementById("flashcardPicker").style.display = "none";
  const area = document.getElementById("flashcardArea");
  area.style.display = "flex";
  showFlashcard();
};

function showFlashcard() {
  const fc = flashcards[flashIndex];
  if (!fc) return;
  const card = document.getElementById("flashcard");
  const front = document.getElementById("fcFront");
  const back  = document.getElementById("fcBack");
  const prog  = document.getElementById("flashProgress");
  if (front) front.textContent = fc.q;
  if (back)  back.textContent  = fc.a;
  if (prog)  prog.textContent  = `${flashIndex + 1} / ${flashcards.length}`;
  if (card)  card.classList.remove("flipped");
  flashFlipped = false;
}

window.flipCard = function() { flashFlipped = !flashFlipped; document.getElementById("flashcard")?.classList.toggle("flipped", flashFlipped); };
window.nextFlash = function() { if (flashIndex < flashcards.length - 1) { flashIndex++; showFlashcard(); } else showToast("End of flashcards! 🎉", "success"); };
window.prevFlash = function() { if (flashIndex > 0) { flashIndex--; showFlashcard(); } };
window.closeFcArea = function() { document.getElementById("flashcardArea").style.display = "none"; document.getElementById("flashcardPicker").style.display = "grid"; };

// ================================================
// LEADERBOARD — real-time, all users
// ================================================
async function renderLeaderboard() {
  // If Supabase is connected, fetch all users + results from the real database
  if (USE_SUPABASE) {
    try {
      const [sbUsers, sbResults] = await Promise.all([
        sb.query("users", { select: "*", order: "created_at.desc" }),
        sb.query("results", { select: "*", order: "created_at.desc" })
      ]);
      if (sbUsers && sbUsers.length > 0) {
        // Merge Supabase users into localStorage so leaderboard is cross-device
        const localUsers = getUsers();
        sbUsers.forEach(su => {
          const i = localUsers.findIndex(u => u.id === su.id);
          const merged = { ...su, id: su.id, username: su.username, email: su.email, plan: su.plan, wallet: su.wallet, referralCode: su.referral_code, joinDate: su.created_at ? new Date(su.created_at).toLocaleDateString("en-NG") : "—" };
          if (i >= 0) localUsers[i] = { ...localUsers[i], ...merged };
          else localUsers.push(merged);
        });
        saveUsers(localUsers);
        if (sbResults && sbResults.length > 0) {
          const localResults = getResults();
          sbResults.forEach(sr => {
            if (!localResults.find(r => r.id === sr.id)) localResults.push({ ...sr, userId: sr.user_id, subjectName: sr.subject_name });
          });
          saveResults(localResults);
        }
      }
    } catch(e) { console.warn("Leaderboard Supabase fetch:", e); }
  }

  const users   = getUsers();
  const results = getResults();

  const scored = users.map(u => {
    const ur = results.filter(r => r.userId === u.id);
    const avg  = ur.length ? Math.round(ur.reduce((a, r) => a + r.percent, 0) / ur.length) : 0;
    const best = ur.length ? Math.max(...ur.map(r => r.percent)) : 0;
    return { ...u, examCount: ur.length, avgScore: avg, bestScore: best };
  }).sort((a, b) => {
    if (b.avgScore !== a.avgScore) return b.avgScore - a.avgScore;
    return b.examCount - a.examCount;
  });

  const withExams    = scored.filter(u => u.examCount > 0);
  const withoutExams = scored.filter(u => u.examCount === 0);
  const allRanked    = [...withExams, ...withoutExams];
  const topThree     = allRanked.slice(0, 3);
  const rest         = allRanked.slice(3);

  const medals  = ["🥇","🥈","🥉"];
  const podium  = document.getElementById("lbPodium");
  const tableEl = document.getElementById("lbTable");
  const totalEl = document.getElementById("lbTotal");
  if (totalEl) totalEl.textContent = allRanked.length + " member" + (allRanked.length !== 1 ? "s" : "") + " · ranked by average score";

  const podiumOrder = topThree.length >= 3
    ? [topThree[1], topThree[0], topThree[2]]
    : topThree;

  if (podium) {
    if (!topThree.length) {
      podium.innerHTML = '<div class="lb-empty"><i class="ti ti-trophy"></i><p>No exam results yet. Be the first!</p></div>';
    } else {
      podium.innerHTML = podiumOrder.map(u => {
        const rank  = topThree.indexOf(u);
        const isYou = currentUser && u.id === currentUser.id;
        const cls   = ["gold","silver","bronze"][rank] || "";
        return `<div class="lb-podium-item ${cls} ${isYou ? "lb-you" : ""}">
          <div class="lb-medal">${medals[rank] || (rank + 1)}</div>
          <div class="lb-avatar" style="background:${avatarColor(u.id)}">${(u.username || "??").slice(0,2).toUpperCase()}</div>
          <div class="lb-name">${u.username}${isYou ? " <span class='lb-you-tag'>You</span>" : ""}</div>
          <div class="lb-avg">${u.avgScore}%</div>
          <div class="lb-exams">${u.examCount} exam${u.examCount !== 1 ? "s" : ""}</div>
        </div>`;
      }).join("");
    }
  }

  if (tableEl) {
    tableEl.innerHTML = allRanked.map((u, i) => {
      const isYou    = currentUser && u.id === currentUser.id;
      const rankNum  = i + 1;
      const rankIcon = rankNum <= 3 ? medals[rankNum - 1] : rankNum;
      const planBadge = u.plan && u.plan !== "free"
        ? `<span class="lb-plan-badge lb-plan-${u.plan}">${u.plan}</span>` : "";
      return `<div class="lb-row ${isYou ? "lb-row--you" : ""}">
        <div class="lb-row-rank">${rankIcon}</div>
        <div class="lb-row-avatar" style="background:${avatarColor(u.id)}">${(u.username||"??").slice(0,2).toUpperCase()}</div>
        <div class="lb-row-info">
          <div class="lb-row-name">${u.username}${isYou ? " <span class='lb-you-tag'>You</span>" : ""} ${planBadge}</div>
          <div class="lb-row-sub">Joined ${u.joinDate || "—"}</div>
        </div>
        <div class="lb-row-exams">${u.examCount} exam${u.examCount !== 1 ? "s" : ""}</div>
        <div class="lb-row-best">${u.examCount ? u.bestScore + "% best" : "—"}</div>
        <div class="lb-row-score ${u.examCount ? "lb-has-score" : "lb-no-score"}">${u.examCount ? u.avgScore + "%" : "No exams"}</div>
      </div>`;
    }).join("") || '<div class="lb-empty"><i class="ti ti-users"></i><p>No users yet</p></div>';
  }
}
  const users   = getUsers();
  const results = getResults();

  // Build scored list for every user who has taken at least one exam
  const scored = users.map(u => {
    const ur = results.filter(r => r.userId === u.id);
    const avg = ur.length ? Math.round(ur.reduce((a, r) => a + r.percent, 0) / ur.length) : 0;
    const best = ur.length ? Math.max(...ur.map(r => r.percent)) : 0;
    const refs = getReferrals().filter(r => r.referrerId === u.id).length;
    return { ...u, examCount: ur.length, avgScore: avg, bestScore: best, referrals: refs };
  }).sort((a, b) => {
    // Sort by: avg score first, then exam count as tiebreaker
    if (b.avgScore !== a.avgScore) return b.avgScore - a.avgScore;
    return b.examCount - a.examCount;
  });


// ================================================
// REFERRAL
// ================================================
function updateReferralUI() {
  if (!currentUser) return;
  const linkInput = document.getElementById("refLinkInput");
  const refCode = currentUser.referralCode || ("EX" + currentUser.id.substr(-6).toUpperCase());
  if (linkInput) linkInput.value = `https://examify.ng/signup?ref=${refCode}`;

  const refs = getReferrals().filter(r => r.referrerId === currentUser.id);
  setText("refCount", refs.length);
  const totalEarned = refs.reduce((a, r) => a + (r.earned || 0), 0);
  setText("refEarned", "₦" + totalEarned.toLocaleString("en-NG"));

  const hist = document.getElementById("refHistory");
  if (hist) hist.innerHTML = refs.length
    ? refs.map(r => `<div class="wallet-tx-row">
        <div class="wtx-icon wtx-credit"><i class="ti ti-user-check"></i></div>
        <div class="wtx-info"><div class="wtx-type">${r.referredName} signed up</div><div class="wtx-date">${r.date || ""}</div></div>
        <div class="wtx-amount credit">+₦${(r.earned || 0).toLocaleString("en-NG")}</div>
      </div>`).join("")
    : '<div class="empty-state"><i class="ti ti-users"></i><p>No referrals yet. Share your link!</p></div>';
}

window.copyRefLink = function() {
  const input = document.getElementById("refLinkInput");
  if (!input) return;
  navigator.clipboard.writeText(input.value).then(() => showToast("Link copied! 🔗", "success")).catch(() => { input.select(); document.execCommand("copy"); showToast("Link copied!", "success"); });
};

// ================================================
// WALLET
// ================================================
function updateWalletBalance() {
  if (!currentUser) return;
  // Always read fresh from localStorage
  const users = getUsers();
  const freshUser = users.find(u => u.id === currentUser.id);
  if (freshUser) currentUser.wallet = Math.max(0, parseFloat(freshUser.wallet) || 0);

  const bal = Math.max(0, parseFloat(currentUser.wallet) || 0);
  const formatted = "₦" + bal.toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  // Update all balance display elements (there may be multiple)
  ["walletBalance", "walletBalanceAlt"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.textContent = formatted;
  });

  renderWalletHistory();
}

function renderWalletHistory() {
  const hist = document.getElementById("walletHistory");
  if (!hist) return;
  const txs = getWalletTxs().filter(t => t.userId === currentUser?.id);
  if (!txs.length) { hist.innerHTML = '<div class="empty-state"><i class="ti ti-receipt"></i><p>No transactions yet. Fund your wallet to get started.</p></div>'; return; }
  hist.innerHTML = [...txs].reverse().map(t => {
    const isCredit = t.type === "credit";
    const label = t.description || (isCredit ? "Deposit" : "Debit");
    const amt = Math.abs(t.amount || 0);
    return `<div class="wallet-tx-row">
      <div class="wtx-icon ${isCredit ? "wtx-credit" : "wtx-debit"}">
        <i class="ti ${isCredit ? "ti-arrow-down-left" : "ti-arrow-up-right"}"></i>
      </div>
      <div class="wtx-info">
        <div class="wtx-type">${label}</div>
        <div class="wtx-date">${t.date || ""}</div>
      </div>
      <div class="wtx-amount ${isCredit ? "credit" : "debit"}">
        ${isCredit ? "+" : "−"}₦${amt.toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
      </div>
    </div>`;
  }).join("");
}

function addWalletTx(userId, type, amountNaira, description) {
  const amt = Math.abs(parseFloat(amountNaira) || 0);
  if (amt === 0) return;

  // Save transaction
  const txs = getWalletTxs();
  txs.push({
    id: "T" + Date.now(),
    userId, type, amount: amt, description,
    date: new Date().toLocaleDateString("en-NG"),
    time: new Date().toLocaleTimeString("en-NG", { hour:"2-digit", minute:"2-digit" })
  });
  saveWalletTxs(txs);

  // Update user wallet balance in localStorage
  const users = getUsers();
  const idx = users.findIndex(u => u.id === userId);
  if (idx >= 0) {
    const prev = parseFloat(users[idx].wallet) || 0;
    const change = type === "credit" ? amt : -amt;
    users[idx].wallet = Math.max(0, prev + change);
    saveUsers(users);
    // Sync currentUser if it's the same user
    if (currentUser && currentUser.id === userId) {
      currentUser.wallet = users[idx].wallet;
    }
  }

  // Mirror to Supabase
  sbSaveWalletTx({ user_id: userId, type, amount: amt, description });
}

window.openFundModal  = function() { openModal("fundModal"); };
window.openWithdrawModal = function() { openModal("withdrawModal"); };

window.processFund = function() {
  const amountInput = document.getElementById("fundAmount");
  const amount = parseFloat(amountInput?.value);
  if (!amount || amount < 100) return showToast("Minimum deposit is ₦100", "warn");
  if (!currentUser) return showToast("Please log in first", "warn");

  closeModal("fundModal");

  payWithPaystack(amount * 100, currentUser.email, (ref) => {
    // 1. Add to wallet (updates both localStorage and currentUser.wallet)
    addWalletTx(currentUser.id, "credit", amount, "Wallet Deposit");

    // 2. Force re-read from localStorage so balance is fresh
    const users = getUsers();
    const freshUser = users.find(u => u.id === currentUser.id);
    if (freshUser) currentUser.wallet = freshUser.wallet;

    // 3. Update the balance display element directly
    const balEl = document.getElementById("walletBalance");
    if (balEl) balEl.textContent = "₦" + (currentUser.wallet || 0).toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    // 4. Refresh full wallet view
    updateWalletBalance();

    // 5. Switch to wallet view so user can see their balance
    switchView("wallet");

    showToast(`✅ ₦${amount.toLocaleString()} added to your wallet!`, "success");
    addNotification("payment", `Wallet funded: ₦${amount.toLocaleString()} — Ref: ${ref}`);

    sbSavePayment({ user_id: currentUser.id, username: currentUser.username, amount, type: "wallet", reference: ref, status: "success" });
    const pays2 = JSON.parse(localStorage.getItem("ef_payments") || "[]");
    pays2.push({ userId: currentUser.id, username: currentUser.username, amount, type: "wallet", reference: ref, status: "success", date: new Date().toLocaleDateString("en-NG") });
    localStorage.setItem("ef_payments", JSON.stringify(pays2));

    // Clear the input
    if (amountInput) amountInput.value = "";
  });
};

window.processWithdraw = function() {
  const amount   = parseFloat(document.getElementById("withdrawAmount")?.value);
  const bankName = document.getElementById("withdrawBankName")?.value.trim();
  const acctNum  = document.getElementById("withdrawAcctNum")?.value.trim();
  const acctName = document.getElementById("withdrawAcctName")?.value.trim();
  const phone    = document.getElementById("withdrawPhone")?.value.trim();

  if (!amount || amount < 500) return showToast("Minimum withdrawal is ₦500", "warn");
  if (!bankName) return showToast("Please select your bank", "warn");
  if (!acctNum || acctNum.length !== 10 || !/^\d{10}$/.test(acctNum)) return showToast("Enter a valid 10-digit account number", "warn");
  if (!acctName) return showToast("Please enter your account name", "warn");
  if ((currentUser?.wallet || 0) < amount) return showToast(`Insufficient balance. Your wallet has ₦${(currentUser?.wallet||0).toLocaleString()}`, "warn");

  const wEntry = {
    id: "W" + Date.now(), userId: currentUser.id, username: currentUser.username,
    amount, bankName, acctNum, acctName, phone: phone || "",
    status: "pending",
    date: new Date().toLocaleDateString("en-NG"),
    time: new Date().toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" })
  };
  const withdrawals = JSON.parse(localStorage.getItem("ef_withdrawals") || "[]");
  withdrawals.push(wEntry);
  localStorage.setItem("ef_withdrawals", JSON.stringify(withdrawals));
  sbSaveWithdrawal(wEntry);

  addWalletTx(currentUser.id, "debit", amount, `Withdrawal → ${bankName}`);
  updateWalletBalance();
  closeModal("withdrawModal");
  addNotification("payment", `Withdrawal of ₦${amount.toLocaleString()} to ${bankName} is pending approval.`);
  showToast("Withdrawal request submitted! Processed within 24–48 hours.", "success");
  callPayoutFunction(wEntry);
  ["withdrawAmount","withdrawAcctNum","withdrawAcctName","withdrawPhone"].forEach(id => {
    const el = document.getElementById(id); if (el) el.value = "";
  });
  const sel2 = document.getElementById("withdrawBankName"); if (sel2) sel2.value = "";
};

// ================================================
// SETTINGS
// ================================================
window.saveSettings = function() {
  const name  = document.getElementById("settingsName")?.value.trim();
  const email = document.getElementById("settingsEmail")?.value.trim();
  if (!name || !email) return showToast("Please fill in all fields", "warn");
  const users = getUsers();
  const i = users.findIndex(u => u.id === currentUser.id);
  if (i < 0) return;
  users[i].username = name;
  users[i].email    = email;
  saveUsers(users);
  currentUser.username = name;
  currentUser.email    = email;
  setUserUI();
  showToast("Profile updated!", "success");
};

window.changePassword = function() {
  const oldPass = document.getElementById("oldPass")?.value;
  const newPass = document.getElementById("newPass")?.value;
  if (!oldPass || !newPass) return showToast("Please fill in both fields", "warn");
  if (currentUser.password !== oldPass) return showToast("Current password is incorrect", "warn");
  if (newPass.length < 6) return showToast("Password must be at least 6 characters", "warn");
  const users = getUsers();
  const i = users.findIndex(u => u.id === currentUser.id);
  users[i].password = newPass;
  saveUsers(users);
  currentUser.password = newPass;
  document.getElementById("oldPass").value = "";
  document.getElementById("newPass").value = "";
  showToast("Password changed successfully!", "success");
};

window.handleAvatarUpload = function(e) {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = function(ev) {
    currentUser.avatar = ev.target.result;
    const users = getUsers();
    const i = users.findIndex(u => u.id === currentUser.id);
    if (i >= 0) { users[i].avatar = currentUser.avatar; saveUsers(users); }
    setUserUI();
    showToast("Profile picture updated!", "success");
  };
  reader.readAsDataURL(file);
};

// ================================================
// UPGRADE / PAYMENT
// ================================================
window.openUpgradeModal = function() { openModal("upgradeModal"); };

window.selectPlan = function(plan) {
  selectedPlan = plan;
  document.querySelectorAll(".mplan").forEach(m => m.classList.remove("mplan--active"));
  const planMap = { pro: 0, max: 1, vip: 2 };
  const cards = document.querySelectorAll(".mplan");
  if (cards[planMap[plan]]) cards[planMap[plan]].classList.add("mplan--active");
  ["selectPro","selectMax","selectVip"].forEach(id => { const el = document.getElementById(id); if (el) el.textContent = "Select"; });
  const selectEls = { pro: "selectPro", max: "selectMax", vip: "selectVip" };
  const el = document.getElementById(selectEls[plan]);
  if (el) el.textContent = "Selected";
};

const PLAN_PRICES_NGN = { pro: 750000, max: 1500000, vip: 3000000 }; // kobo: ₦7,500 / ₦15,000 / ₦30,000

window.proceedToPayment = function() {
  if (!currentUser) return;
  const amountKobo = PLAN_PRICES_NGN[selectedPlan] || PLAN_PRICES_NGN.pro;
  const amountNaira = amountKobo / 100;
  closeModal("upgradeModal");
  payWithPaystack(amountKobo, currentUser.email, (ref) => {
    const users = getUsers();
    const i = users.findIndex(u => u.id === currentUser.id);
    if (i >= 0) { users[i].plan = selectedPlan; saveUsers(users); currentUser.plan = selectedPlan; }
    setUserUI();
    showToast(`🎉 You're now on ${planLabel(selectedPlan)}!`, "success");
    // Record as subscription — NOT a wallet debit (subscription is a separate payment, not from wallet)
    const txs = getWalletTxs();
    txs.push({ id: "T" + Date.now(), userId: currentUser.id, type: "subscription", amount: amountNaira, description: `${planLabel(selectedPlan)} Subscription`, date: new Date().toLocaleDateString("en-NG") });
    saveWalletTxs(txs);
    addNotification("payment", `${planLabel(selectedPlan)} activated — ₦${amountNaira.toLocaleString()} paid. Ref: ${ref}`);
    sbSavePayment({ user_id: currentUser.id, username: currentUser.username, amount: amountNaira, type: "subscription", plan: selectedPlan, reference: ref, status: "success" });
    sbSaveUser(currentUser);
    const pays = JSON.parse(localStorage.getItem("ef_payments") || "[]");
    pays.push({ userId: currentUser.id, username: currentUser.username, amount: amountNaira, type: "subscription", plan: selectedPlan, reference: ref, status: "success", date: new Date().toLocaleDateString("en-NG") });
    localStorage.setItem("ef_payments", JSON.stringify(pays));
    updateWalletBalance(); // refresh display
  });
};

function payWithPaystack(amountKobo, email, onSuccess) {
  if (typeof PaystackPop === "undefined") {
    showToast("Payment gateway not loaded. Check connection.", "warn");
    return;
  }
  const handler = PaystackPop.setup({
    key: PAYSTACK_PUBLIC_KEY,
    email: email,
    amount: amountKobo,
    currency: "NGN",
    ref: "EX" + Date.now() + Math.floor(Math.random() * 99999),
    metadata: { custom_fields: [{ display_name: "Platform", variable_name: "platform", value: "Examify" }] },
    callback: function(response) { if (onSuccess) onSuccess(response.reference); },
    onClose: function() { showToast("Payment cancelled", "warn"); }
  });
  handler.openIframe();
}

// ================================================
// STUDY TIMER
// ================================================
function fmtTime(s) {
  const h = Math.floor(s / 3600).toString().padStart(2, "0");
  const m = Math.floor((s % 3600) / 60).toString().padStart(2, "0");
  const sec = (s % 60).toString().padStart(2, "0");
  return `${h}:${m}:${sec}`;
}

window.toggleStudyTimer = function() {
  if (studyMaxSecs === 0) { showToast("Pick a duration first", "warn"); return; }
  studyRunning = !studyRunning;
  const btn = document.getElementById("studyPlayBtn");
  if (btn) btn.innerHTML = studyRunning ? '<i class="ti ti-player-pause"></i>' : '<i class="ti ti-player-play"></i>';
  if (studyRunning) {
    studyInterval = setInterval(() => {
      if (!studyRunning || studyTotalSecs <= 0) { clearInterval(studyInterval); studyRunning = false; const b = document.getElementById("studyPlayBtn"); if (b) b.innerHTML = '<i class="ti ti-player-play"></i>'; showToast("Study session complete! 🎉", "success"); return; }
      studyTotalSecs--;
      const el = document.getElementById("studyTimer"); if (el) el.textContent = fmtTime(studyTotalSecs);
      const bar = document.getElementById("studyTimerBar"); if (bar) bar.style.width = (studyTotalSecs / studyMaxSecs * 100) + "%";
    }, 1000);
  } else { clearInterval(studyInterval); }
};

window.resetStudyTimer = function() {
  clearInterval(studyInterval); studyRunning = false; studyTotalSecs = 0; studyMaxSecs = 0;
  const el = document.getElementById("studyTimer"); if (el) el.textContent = "00:00:00";
  const bar = document.getElementById("studyTimerBar"); if (bar) bar.style.width = "100%";
  const btn = document.getElementById("studyPlayBtn"); if (btn) btn.innerHTML = '<i class="ti ti-player-play"></i>';
};

window.setStudyTimer = function(mins) {
  clearInterval(studyInterval);
  studyTotalSecs = studyMaxSecs = mins * 60; studyRunning = true;
  const el = document.getElementById("studyTimer"); if (el) el.textContent = fmtTime(studyTotalSecs);
  const bar = document.getElementById("studyTimerBar"); if (bar) bar.style.width = "100%";
  const btn = document.getElementById("studyPlayBtn"); if (btn) btn.innerHTML = '<i class="ti ti-player-pause"></i>';
  studyInterval = setInterval(() => {
    if (!studyRunning || studyTotalSecs <= 0) { clearInterval(studyInterval); studyRunning = false; const b = document.getElementById("studyPlayBtn"); if (b) b.innerHTML = '<i class="ti ti-player-play"></i>'; showToast("Study session complete! 🎉", "success"); return; }
    studyTotalSecs--;
    if (el) el.textContent = fmtTime(studyTotalSecs);
    if (bar) bar.style.width = (studyTotalSecs / studyMaxSecs * 100) + "%";
  }, 1000);
  showToast(`Study timer set for ${mins} minutes ⏱️`);
};

// ================================================
// MODAL HELPERS
// ================================================
window.openModal = function(id) {
  const el = document.getElementById(id);
  if (el) { el.classList.remove("hidden"); el.style.display = "flex"; }
};
window.closeModal = function(id) {
  const el = document.getElementById(id);
  if (el) { el.style.display = "none"; }
};

// Close modals on overlay click
document.querySelectorAll(".modal-overlay").forEach(overlay => {
  overlay.addEventListener("click", e => {
    if (e.target === overlay) { overlay.style.display = "none"; }
  });
});

// ================================================
// TOAST
// ================================================
let toastTimer;
window.showToast = function(msg, type = "info") {
  const toast = document.getElementById("toast");
  const icon  = document.getElementById("toastIcon");
  const msgEl = document.getElementById("toastMsg");
  if (!toast) return;
  if (msgEl) msgEl.textContent = msg;
  if (icon) icon.className = { info: "ti ti-info-circle", success: "ti ti-check", warn: "ti ti-alert-triangle" }[type] || "ti ti-info-circle";
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 3200);
};

// ================================================
// NOTIFICATIONS SYSTEM
// ================================================
const getNotifications = () => JSON.parse(localStorage.getItem("ef_notifs_" + (currentUser?.id || "guest")) || "[]");
const saveNotifications = d => localStorage.setItem("ef_notifs_" + (currentUser?.id || "guest"), JSON.stringify(d));

function addNotification(type, message) {
  if (!currentUser) return;
  const notifs = getNotifications();
  notifs.unshift({
    id: "N" + Date.now(),
    type,
    message,
    time: new Date().toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" }),
    date: new Date().toLocaleDateString("en-NG"),
    read: false
  });
  // Keep only last 30
  if (notifs.length > 30) notifs.length = 30;
  saveNotifications(notifs);
  renderNotifications();
}

function renderNotifications() {
  const list = document.getElementById("notifList");
  const dot  = document.getElementById("notifDot");
  if (!list) return;
  const notifs = getNotifications();
  const unread = notifs.filter(n => !n.read).length;
  if (dot) dot.style.display = unread > 0 ? "block" : "none";

  if (!notifs.length) {
    list.innerHTML = '<div class="notif-empty"><i class="ti ti-bell-off"></i><p>No notifications yet</p></div>';
    return;
  }

  const iconMap = { exam: "ti-edit", payment: "ti-credit-card", referral: "ti-users-plus", system: "ti-info-circle" };
  list.innerHTML = notifs.map(n =>
    `<div class="notif-item ${n.read ? "" : "notif-item--unread"}">
      <div class="notif-icon"><i class="ti ${iconMap[n.type] || "ti-bell"}"></i></div>
      <div class="notif-body">
        <div class="notif-msg">${n.message}</div>
        <div class="notif-time">${n.date} · ${n.time}</div>
      </div>
    </div>`
  ).join("");
}

window.toggleNotifPanel = function() {
  const panel = document.getElementById("notifPanel");
  if (!panel) return;
  const isOpen = !panel.classList.contains("hidden");
  // Close user menu if open
  document.getElementById("userMenu")?.classList.add("hidden");
  if (isOpen) {
    panel.classList.add("hidden");
  } else {
    panel.classList.remove("hidden");
    // Mark all read
    const notifs = getNotifications();
    notifs.forEach(n => n.read = true);
    saveNotifications(notifs);
    renderNotifications();
  }
};

window.clearNotifications = function() {
  saveNotifications([]);
  renderNotifications();
};

// Close notif panel when clicking outside
document.addEventListener("click", function(e) {
  const panel = document.getElementById("notifPanel");
  const btn   = document.getElementById("notifBtn");
  if (panel && !panel.classList.contains("hidden") && !panel.contains(e.target) && e.target !== btn && !btn?.contains(e.target)) {
    panel.classList.add("hidden");
  }
});

// ================================================
// ANSWER REVIEW
// ================================================
window.openAnswerReview = function() {
  if (!lastResultEntry || !lastResultEntry.questions) {
    showToast("No exam data to review", "warn");
    return;
  }
  const subLabel = document.getElementById("reviewSubLabel");
  if (subLabel) subLabel.textContent = `${lastResultEntry.subjectName} — ${lastResultEntry.score}/${lastResultEntry.total} correct (${lastResultEntry.percent}%)`;

  const list = document.getElementById("reviewList");
  if (!list) return;

  const qs = lastResultEntry.questions;
  const ans = lastResultEntry.answers;

  list.innerHTML = qs.map((q, i) => {
    const userAns = ans[i];
    const correct = q.correct;
    const isRight = userAns === correct;
    const statusClass = isRight ? "review-q--correct" : (userAns === undefined ? "review-q--skipped" : "review-q--wrong");
    const statusLabel = isRight ? "✓ Correct" : (userAns === undefined ? "— Skipped" : "✗ Wrong");

    const optionsHtml = q.options.map((opt, oi) => {
      let cls = "review-opt";
      if (oi === correct) cls += " review-opt--correct";
      if (oi === userAns && userAns !== correct) cls += " review-opt--wrong";
      const marker = oi === correct ? '<span class="review-opt-badge correct-badge">Correct</span>' :
                     (oi === userAns && userAns !== correct ? '<span class="review-opt-badge wrong-badge">Your answer</span>' : "");
      return `<div class="${cls}">${opt}${marker}</div>`;
    }).join("");

    return `<div class="review-q ${statusClass}">
      <div class="review-q-header">
        <span class="review-q-num">Q${i + 1}</span>
        <span class="review-status">${statusLabel}</span>
      </div>
      <div class="review-q-text">${q.q}</div>
      <div class="review-opts">${optionsHtml}</div>
    </div>`;
  }).join("");

  openModal("answerReviewModal");
};

// ================================================
// DARK MODE
// ================================================
function applyTheme(dark) {
  document.documentElement.classList.toggle("dark", dark);
  const icon = document.getElementById("themeIcon");
  if (icon) icon.className = dark ? "ti ti-sun" : "ti ti-moon";
}

window.toggleDarkMode = function() {
  const isDark = document.documentElement.classList.contains("dark");
  applyTheme(!isDark);
  localStorage.setItem("ef_theme", !isDark ? "dark" : "light");
};

// Apply saved theme on load
(function() {
  const saved = localStorage.getItem("ef_theme");
  if (saved === "dark") applyTheme(true);
})();

// ================================================
// ADMIN PANEL (accessed via admin.html or hidden key)
// ================================================
// Admin is in admin.html — secret page with password

// ================================================
// SUBJECTS DATA
// ================================================
const SUBJECTS = [
  { key: "math",       name: "Mathematics",         emoji: "📐", color: "#2563eb", category: "science",    qCount: 20, courseDesc: "Algebra, geometry, calculus, statistics and more." },
  { key: "english",    name: "English Language",    emoji: "📝", color: "#7c3aed", category: "language",   qCount: 20, courseDesc: "Grammar, comprehension, oral English and writing skills." },
  { key: "physics",    name: "Physics",             emoji: "⚛️", color: "#0891b2", category: "science",    qCount: 20, courseDesc: "Mechanics, waves, electricity, magnetism and modern physics." },
  { key: "chemistry",  name: "Chemistry",           emoji: "🧪", color: "#dc2626", category: "science",    qCount: 20, courseDesc: "Atomic structure, bonding, reactions, organic chemistry." },
  { key: "biology",    name: "Biology",             emoji: "🧬", color: "#16a34a", category: "science",    qCount: 20, courseDesc: "Cell biology, genetics, ecology, human physiology." },
  { key: "economics",  name: "Economics",           emoji: "📊", color: "#d97706", category: "commercial", qCount: 20, courseDesc: "Micro and macroeconomics, demand & supply, national income." },
  { key: "government", name: "Government",          emoji: "🏛️", color: "#4f46e5", category: "arts",       qCount: 20, courseDesc: "Political systems, Nigerian constitution, international relations." },
  { key: "geography",  name: "Geography",           emoji: "🌍", color: "#059669", category: "arts",       qCount: 20, courseDesc: "Physical and human geography, maps, climate and resources." },
  { key: "literature", name: "Literature in Eng.",  emoji: "📚", color: "#9d174d", category: "arts",       qCount: 20, courseDesc: "Prose, poetry, drama and African literature in English." },
  { key: "accounting", name: "Accounting",          emoji: "🧾", color: "#0f766e", category: "commercial", qCount: 20, courseDesc: "Bookkeeping, final accounts, trial balance, financial statements." },
  { key: "commerce",   name: "Commerce",            emoji: "🛒", color: "#b45309", category: "commercial", qCount: 20, courseDesc: "Trade, marketing, banking, insurance and business units." },
  { key: "civic",      name: "Civic Education",     emoji: "🤝", color: "#1d4ed8", category: "arts",       qCount: 20, courseDesc: "Democracy, citizenship, human rights and national values." },
  { key: "further",    name: "Further Mathematics", emoji: "🔢", color: "#7e22ce", category: "science",    qCount: 20, courseDesc: "Complex numbers, matrices, differential equations." },
  { key: "agric",      name: "Agricultural Science",emoji: "🌾", color: "#65a30d", category: "science",    qCount: 20, courseDesc: "Crop science, animal husbandry, soil, agric economics." },
  { key: "cs",         name: "Computer Science",    emoji: "💻", color: "#0ea5e9", category: "science",    qCount: 20, courseDesc: "Programming, data structures, networking, web tech." },
  { key: "crs",        name: "CRS / IRS",           emoji: "✝️", color: "#a16207", category: "arts",       qCount: 20, courseDesc: "Christian/Islamic religious studies and moral education." },
  { key: "history",    name: "History",             emoji: "🏺", color: "#92400e", category: "arts",       qCount: 20, courseDesc: "African, Nigerian and world history from pre-colonial to modern." },
  { key: "french",     name: "French",              emoji: "🇫🇷", color: "#1e40af", category: "language",   qCount: 20, courseDesc: "Grammar, vocabulary, oral French and comprehension." },
  { key: "marketing",  name: "Marketing",           emoji: "📣", color: "#be185d", category: "commercial", qCount: 20, courseDesc: "Market research, promotion, distribution, consumer behaviour." },
  { key: "entrepren",  name: "Entrepreneurship",    emoji: "💡", color: "#f59e0b", category: "commercial", qCount: 20, courseDesc: "Business planning, SME management, innovation and finance." },
  { key: "health",     name: "Health Education",    emoji: "🏥", color: "#ef4444", category: "science",    qCount: 20, courseDesc: "Personal hygiene, nutrition, diseases and health promotion." },
  { key: "homeeco",    name: "Home Economics",      emoji: "🏠", color: "#f97316", category: "arts",       qCount: 20, courseDesc: "Food and nutrition, clothing, family life and household management." },
  { key: "music",      name: "Music",               emoji: "🎵", color: "#8b5cf6", category: "arts",       qCount: 20, courseDesc: "Music theory, African music, instruments and appreciation." },
  { key: "technical",  name: "Technical Drawing",   emoji: "📏", color: "#64748b", category: "science",    qCount: 20, courseDesc: "Plane geometry, solid geometry, engineering drawing." },
  { key: "data",       name: "Data Processing",     emoji: "🖥️", color: "#06b6d4", category: "science",    qCount: 20, courseDesc: "Spreadsheets, databases, word processing and the internet." },
  { key: "finacct",    name: "Financial Accounting",emoji: "💰", color: "#0f766e", category: "commercial", qCount: 20, courseDesc: "Partnership accounts, company accounts, interpretation." },
  { key: "yoruba",     name: "Yoruba",              emoji: "🗣️", color: "#dc2626", category: "language",   qCount: 20, courseDesc: "Yoruba grammar, literature, oral work and prose." },
  { key: "igbo",       name: "Igbo",                emoji: "🗣️", color: "#16a34a", category: "language",   qCount: 20, courseDesc: "Igbo grammar, literature, oral work and prose." },
  { key: "hausa",      name: "Hausa",               emoji: "🗣️", color: "#2563eb", category: "language",   qCount: 20, courseDesc: "Hausa grammar, literature, oral work and prose." },
  { key: "basictech",  name: "Basic Technology",    emoji: "🔧", color: "#475569", category: "science",    qCount: 20, courseDesc: "Simple machines, workshop practice, electronics basics." },
];

// ================================================
// EXAM DATA (sample questions per subject)
// ================================================
const EXAM_DATA = {
  math: [
    { q: "What is the value of 2³?", options: ["6","8","9","12"], correct: 1 },
    { q: "Simplify: 5x + 3x − 2x", options: ["6x","8x","10x","4x"], correct: 0 },
    { q: "What is the area of a circle with radius 7? (π ≈ 22/7)", options: ["154","144","176","132"], correct: 0 },
    { q: "Factorise: x² − 9", options: ["(x−3)(x+3)","(x−9)(x+1)","(x−3)²","(x+9)(x−1)"], correct: 0 },
    { q: "What is 15% of 200?", options: ["30","25","35","20"], correct: 0 },
    { q: "Solve: 3x = 21", options: ["7","8","6","9"], correct: 0 },
    { q: "The sum of angles in a triangle is:", options: ["180°","360°","90°","270°"], correct: 0 },
    { q: "What is the LCM of 4 and 6?", options: ["12","24","8","6"], correct: 0 },
    { q: "Convert 0.25 to a fraction:", options: ["1/4","1/2","1/5","2/5"], correct: 0 },
    { q: "What is √144?", options: ["12","11","13","14"], correct: 0 },
    { q: "If y = 2x + 3, what is y when x = 4?", options: ["11","10","12","9"], correct: 0 },
    { q: "What is the gradient of y = 3x − 7?", options: ["3","−7","7","−3"], correct: 0 },
    { q: "Express 0.4 as a percentage:", options: ["40%","4%","400%","0.4%"], correct: 0 },
    { q: "The median of 2, 4, 6, 8, 10 is:", options: ["6","5","7","8"], correct: 0 },
    { q: "What is 2⁰?", options: ["1","0","2","Undefined"], correct: 0 },
    { q: "Find the perimeter of a rectangle with length 8 and width 5:", options: ["26","40","13","30"], correct: 0 },
    { q: "Which is a prime number?", options: ["13","15","21","9"], correct: 0 },
    { q: "What is log₁₀ 1000?", options: ["3","2","4","10"], correct: 0 },
    { q: "Differentiate y = x³:", options: ["3x²","x²","3x","x³"], correct: 0 },
    { q: "What is the HCF of 12 and 18?", options: ["6","4","9","3"], correct: 0 },
  ],
  english: [
    { q: "Choose the correct plural of 'child':", options: ["children","childs","childrens","child"], correct: 0 },
    { q: "Which sentence is correct?", options: ["She doesn't know him.","She don't know him.","She not know him.","She didn't knows him."], correct: 0 },
    { q: "Identify the noun in: 'The cat sat on the mat':", options: ["cat","sat","on","the"], correct: 0 },
    { q: "What is the antonym of 'benevolent'?", options: ["malevolent","generous","kind","virtuous"], correct: 0 },
    { q: "Choose the correct tense: 'She ___ to school yesterday':", options: ["went","goes","has gone","will go"], correct: 0 },
    { q: "A word that describes a noun is called:", options: ["Adjective","Adverb","Verb","Preposition"], correct: 0 },
    { q: "Which is a conjunction?", options: ["because","quickly","run","the"], correct: 0 },
    { q: "The synonym of 'vivid' is:", options: ["bright","dull","faint","dim"], correct: 0 },
    { q: "What punctuation ends a question?", options: ["?","!",".","  ,"], correct: 0 },
    { q: "Identify the verb: 'The dog barked loudly':", options: ["barked","dog","loudly","the"], correct: 0 },
    { q: "'She is as bold as a lion' is an example of:", options: ["Simile","Metaphor","Hyperbole","Alliteration"], correct: 0 },
    { q: "What is the past tense of 'run'?", options: ["ran","runned","run","running"], correct: 0 },
    { q: "Choose the correct spelling:", options: ["necessary","necesary","neccessary","neccesary"], correct: 0 },
    { q: "Which sentence uses passive voice?", options: ["The book was read by her.","She read the book.","She is reading.","She will read."], correct: 0 },
    { q: "A word that sounds like another but has different meaning:", options: ["Homophone","Synonym","Antonym","Metaphor"], correct: 0 },
    { q: "The main idea of a passage is called its:", options: ["Theme","Plot","Setting","Character"], correct: 0 },
    { q: "Select the correct article: '___ umbrella':", options: ["an","a","the","no article"], correct: 0 },
    { q: "Which is a preposition?", options: ["under","jump","happy","slowly"], correct: 0 },
    { q: "What is the superlative of 'good'?", options: ["best","better","goodest","most good"], correct: 0 },
    { q: "A speech by one person in a play is called:", options: ["Monologue","Dialogue","Prologue","Epilogue"], correct: 0 },
  ],
  physics: [
    { q: "What is the SI unit of force?", options: ["Newton","Joule","Watt","Pascal"], correct: 0 },
    { q: "Speed is defined as:", options: ["Distance / Time","Distance × Time","Mass × Velocity","Force / Area"], correct: 0 },
    { q: "What does 'P = IV' represent?", options: ["Electrical power","Pressure","Momentum","Potential energy"], correct: 0 },
    { q: "The bending of light at a boundary is called:", options: ["Refraction","Reflection","Diffraction","Dispersion"], correct: 0 },
    { q: "Which law states F = ma?", options: ["Newton's 2nd Law","Newton's 1st Law","Newton's 3rd Law","Ohm's Law"], correct: 0 },
    { q: "What is the unit of electrical resistance?", options: ["Ohm","Volt","Ampere","Farad"], correct: 0 },
    { q: "Which wave does NOT need a medium to travel?", options: ["Electromagnetic","Sound","Water","Seismic"], correct: 0 },
    { q: "Kinetic energy formula is:", options: ["½mv²","mgh","mv","Fd"], correct: 0 },
    { q: "What is absolute zero in Celsius?", options: ["−273°C","0°C","−100°C","273°C"], correct: 0 },
    { q: "An object in uniform circular motion has:", options: ["Centripetal acceleration","Zero acceleration","Constant velocity","Zero force"], correct: 0 },
    { q: "The property of a body resisting change in motion is called:", options: ["Inertia","Momentum","Impulse","Weight"], correct: 0 },
    { q: "Pressure in a liquid depends on:", options: ["Depth","Volume","Shape","Colour"], correct: 0 },
    { q: "What converts mechanical energy to electrical energy?", options: ["Generator","Motor","Transformer","Battery"], correct: 0 },
    { q: "The frequency of a wave multiplied by wavelength gives:", options: ["Wave speed","Amplitude","Period","Energy"], correct: 0 },
    { q: "Nuclear fission is:", options: ["Splitting of nucleus","Fusion of nuclei","Radioactive decay","Electron emission"], correct: 0 },
    { q: "The angle of incidence equals angle of reflection — this is:", options: ["Law of reflection","Snell's Law","Hooke's Law","Boyle's Law"], correct: 0 },
    { q: "Unit of energy:", options: ["Joule","Watt","Newton","Pascal"], correct: 0 },
    { q: "Which colour of light has the highest frequency?", options: ["Violet","Red","Green","Yellow"], correct: 0 },
    { q: "Ohm's Law states:", options: ["V = IR","P = IV","F = ma","E = mc²"], correct: 0 },
    { q: "An object at rest remains at rest — Newton's:", options: ["1st Law","2nd Law","3rd Law","Law of gravity"], correct: 0 },
  ],
  chemistry: [
    { q: "What is the atomic number of Carbon?", options: ["6","12","8","14"], correct: 0 },
    { q: "Water is chemically represented as:", options: ["H₂O","HO₂","H₂O₂","OH"], correct: 0 },
    { q: "The process of separating mixtures using boiling points is:", options: ["Distillation","Filtration","Evaporation","Chromatography"], correct: 0 },
    { q: "Which gas is produced when acids react with metals?", options: ["Hydrogen","Oxygen","Carbon dioxide","Nitrogen"], correct: 0 },
    { q: "An element with 17 protons is:", options: ["Chlorine","Sodium","Potassium","Sulphur"], correct: 0 },
    { q: "Acid + Base → Salt + ___:", options: ["Water","Hydrogen","Oxygen","Carbon dioxide"], correct: 0 },
    { q: "The noble gas in Group 18, Period 2 is:", options: ["Neon","Argon","Helium","Krypton"], correct: 0 },
    { q: "What is the valency of Oxygen?", options: ["2","1","3","4"], correct: 0 },
    { q: "Avogadro's number is approximately:", options: ["6.02 × 10²³","3.14 × 10⁸","9.8 × 10²","1.6 × 10⁻¹⁹"], correct: 0 },
    { q: "Organic compounds mainly contain:", options: ["Carbon","Nitrogen","Sulphur","Phosphorus"], correct: 0 },
    { q: "Which is a strong acid?", options: ["HCl","CH₃COOH","H₂CO₃","HNO₂"], correct: 0 },
    { q: "Rusting of iron is an example of:", options: ["Oxidation","Reduction","Neutralisation","Decomposition"], correct: 0 },
    { q: "Isotopes have the same number of:", options: ["Protons","Neutrons","Electrons","Nucleons"], correct: 0 },
    { q: "Which bond involves sharing of electrons?", options: ["Covalent","Ionic","Metallic","Hydrogen"], correct: 0 },
    { q: "pH of pure water is:", options: ["7","0","14","1"], correct: 0 },
    { q: "The allotropes of Carbon include:", options: ["Diamond and graphite","Iron and steel","Salt and sugar","Gold and silver"], correct: 0 },
    { q: "Electrolysis is used to:", options: ["Extract metals","Distil liquids","Filter solids","Boil water"], correct: 0 },
    { q: "The formula for sodium chloride is:", options: ["NaCl","NaOH","Na₂O","NaCO₃"], correct: 0 },
    { q: "Alkanes are ___:", options: ["Saturated hydrocarbons","Unsaturated hydrocarbons","Aromatic compounds","Carboxylic acids"], correct: 0 },
    { q: "What is the molar mass of CO₂? (C=12, O=16)", options: ["44 g/mol","28 g/mol","32 g/mol","40 g/mol"], correct: 0 },
  ],
  economics: [
    { q: "What is the definition of scarcity in economics?", options: ["Limited resources relative to unlimited wants","Too many resources","Low prices","High demand only"], correct: 0 },
    { q: "When price rises and demand falls, this is:", options: ["Law of demand","Law of supply","Elasticity","Inflation"], correct: 0 },
    { q: "GDP stands for:", options: ["Gross Domestic Product","General Domestic Price","Gross Demand Price","General Development Plan"], correct: 0 },
    { q: "A market where one seller dominates is called:", options: ["Monopoly","Oligopoly","Perfect competition","Duopoly"], correct: 0 },
    { q: "What does PPC stand for?", options: ["Production Possibility Curve","Price Per Commodity","Public Private Corporation","Per Capita Production"], correct: 0 },
    { q: "The study of individual economic units is:", options: ["Microeconomics","Macroeconomics","Econometrics","Development economics"], correct: 0 },
    { q: "Inflation means:", options: ["General rise in price levels","Fall in prices","Rise in employment","Fall in GDP"], correct: 0 },
    { q: "Which is NOT a factor of production?", options: ["Money","Land","Labour","Capital"], correct: 0 },
    { q: "When supply exceeds demand, price:", options: ["Falls","Rises","Remains same","Doubles"], correct: 0 },
    { q: "Elasticity of demand measures:", options: ["Responsiveness of demand to price change","Total demand","Market size","Consumer income"], correct: 0 },
    { q: "Fiscal policy involves:", options: ["Government spending and taxation","Central bank interest rates","Import tariffs only","Foreign exchange"], correct: 0 },
    { q: "The opportunity cost is:", options: ["Value of the next best alternative forgone","Production cost","Selling price","Total cost"], correct: 0 },
    { q: "An entrepreneur's reward is:", options: ["Profit","Wages","Rent","Interest"], correct: 0 },
    { q: "Which is a merit good?", options: ["Education","Cigarettes","Luxury cars","Alcohol"], correct: 0 },
    { q: "Balance of trade is:", options: ["Exports minus imports","GDP minus GNP","Tax minus spending","Savings minus investment"], correct: 0 },
    { q: "Central Bank of Nigeria is a:", options: ["Banker's bank","Commercial bank","Merchant bank","Development bank"], correct: 0 },
    { q: "A subsidy causes the supply curve to:", options: ["Shift right","Shift left","Become vertical","Stay same"], correct: 0 },
    { q: "Devaluation makes exports:", options: ["Cheaper","More expensive","Same price","Unavailable"], correct: 0 },
    { q: "Perfect elasticity of demand is:", options: ["Infinite (horizontal)","Zero (vertical)","Equal to 1","Less than 1"], correct: 0 },
    { q: "The quantity theory of money: MV = ___:", options: ["PT","PQ","TR","MC"], correct: 0 },
  ],
  government: [
    { q: "Nigeria became a republic in:", options: ["1963","1960","1966","1979"], correct: 0 },
    { q: "The principle of separation of powers was proposed by:", options: ["Montesquieu","Locke","Hobbes","Rousseau"], correct: 0 },
    { q: "The Nigerian constitution currently in use was made in:", options: ["1999","1979","1989","2003"], correct: 0 },
    { q: "The legislature makes:", options: ["Laws","Judgements","Policies","Budgets only"], correct: 0 },
    { q: "ECOWAS was established in:", options: ["1975","1963","1980","1995"], correct: 0 },
    { q: "Federalism means:", options: ["Division of powers between central and state","Only central government","Only state powers","Military rule"], correct: 0 },
    { q: "The Head of State in Nigeria is the:", options: ["President","Senate President","Chief Justice","Governor"], correct: 0 },
    { q: "Which organ interprets the law?", options: ["Judiciary","Legislature","Executive","Cabinet"], correct: 0 },
    { q: "Sovereignty means:", options: ["Supreme authority of the state","People's vote","Military power","Economic strength"], correct: 0 },
    { q: "A unitary system has:", options: ["One central government","Multiple governments","Federal states","No constitution"], correct: 0 },
    { q: "The OAU became AU in:", options: ["2002","1963","1991","2010"], correct: 0 },
    { q: "Nigeria's official language is:", options: ["English","Hausa","Yoruba","Igbo"], correct: 0 },
    { q: "INEC stands for:", options: ["Independent National Electoral Commission","International Nigerian Election Committee","Independent National Election Committee","Internal National Electoral Commission"], correct: 0 },
    { q: "A bicameral legislature has:", options: ["Two chambers","One chamber","Three chambers","Four chambers"], correct: 0 },
    { q: "The Senate in Nigeria has how many members?", options: ["109","360","120","144"], correct: 0 },
    { q: "Totalitarianism is a system where:", options: ["State controls all aspects of life","People govern themselves","Power is shared","There are regular elections"], correct: 0 },
    { q: "The right to vote is called:", options: ["Franchise","Citizenship","Freedom","Mandate"], correct: 0 },
    { q: "Pressure groups aim to:", options: ["Influence government policy","Seek election","Overthrow government","Control economy"], correct: 0 },
    { q: "The UN was established in:", options: ["1945","1918","1960","1939"], correct: 0 },
    { q: "Coup d'état means:", options: ["Sudden overthrow of government","Elections","Constitutional change","War between nations"], correct: 0 },
  ],
  biology: [
    { q: "What is the powerhouse of the cell?", options: ["Mitochondria","Nucleus","Ribosome","Chloroplast"], correct: 0 },
    { q: "Photosynthesis occurs in:", options: ["Chloroplasts","Mitochondria","Vacuoles","Cell wall"], correct: 0 },
    { q: "DNA stands for:", options: ["Deoxyribonucleic Acid","Double Nucleic Acid","Deoxyribose Nucleic Acid","Double Nucleotide Acid"], correct: 0 },
    { q: "The process by which cells divide is called:", options: ["Mitosis","Meiosis","Osmosis","Diffusion"], correct: 0 },
    { q: "Blood type determined by which antigen?", options: ["ABO antigens","Rh factor only","Protein antigens","None"], correct: 0 },
    { q: "Respiration equation includes:", options: ["Glucose + O₂ → CO₂ + H₂O + Energy","CO₂ + H₂O → Glucose + O₂","Glucose → H₂O + O₂","O₂ → CO₂ + Glucose"], correct: 0 },
    { q: "The study of heredity is called:", options: ["Genetics","Ecology","Physiology","Taxonomy"], correct: 0 },
    { q: "Which organ produces bile?", options: ["Liver","Pancreas","Kidney","Stomach"], correct: 0 },
    { q: "Osmosis is the movement of:", options: ["Water across a semi-permeable membrane","Solute across membrane","All molecules","Oxygen only"], correct: 0 },
    { q: "Bacteria are:", options: ["Prokaryotes","Eukaryotes","Fungi","Viruses"], correct: 0 },
    { q: "The backbone is part of the:", options: ["Axial skeleton","Appendicular skeleton","Skull","Ribs only"], correct: 0 },
    { q: "Chromosomes are found in the:", options: ["Nucleus","Cytoplasm","Cell membrane","Vacuole"], correct: 0 },
    { q: "Which vitamin is produced from sunlight?", options: ["Vitamin D","Vitamin A","Vitamin C","Vitamin B"], correct: 0 },
    { q: "The function of the kidney is:", options: ["Excretion and osmoregulation","Digestion","Respiration","Reproduction"], correct: 0 },
    { q: "Enzymes are:", options: ["Biological catalysts","Vitamins","Hormones","Fats"], correct: 0 },
    { q: "Malaria is caused by:", options: ["Plasmodium","Bacteria","Virus","Fungi"], correct: 0 },
    { q: "The largest organ in the body is:", options: ["Skin","Liver","Brain","Lungs"], correct: 0 },
    { q: "Transpiration occurs through:", options: ["Stomata","Roots","Xylem","Phloem"], correct: 0 },
    { q: "Blood is a type of:", options: ["Connective tissue","Epithelial tissue","Muscle tissue","Nerve tissue"], correct: 0 },
    { q: "Which blood group is the universal donor?", options: ["O−","AB+","A−","B+"], correct: 0 },
  ]
};

// ================================================
// FILL REMAINING SUBJECTS WITH REAL QUESTIONS
// ================================================
const EXTRA_EXAM_DATA = {
  government: [
    { q: "The Nigerian constitution in operation since 1999 is a:", options: ["Federal constitution","Unitary constitution","Confederal constitution","Rigid constitution"], correct: 0 },
    { q: "Who is the Head of State in Nigeria?", options: ["The President","The Senate President","The Chief Justice","The Vice President"], correct: 0 },
    { q: "INEC stands for:", options: ["Independent National Electoral Commission","International National Electoral Council","Internal Nigerian Electoral Commission","Independent Nigerian Election Committee"], correct: 0 },
    { q: "Federalism involves:", options: ["Division of powers between central and state governments","All power at the centre","All power at the states","Power held by the military"], correct: 0 },
    { q: "The principle of separation of powers was developed by:", options: ["Montesquieu","John Locke","Rousseau","Karl Marx"], correct: 0 },
    { q: "The upper house of the Nigerian National Assembly is:", options: ["The Senate","The House of Representatives","The House of Assembly","The Supreme Court"], correct: 0 },
    { q: "A pressure group aims to:", options: ["Influence government policy without seeking power","Win elections","Form government","Pass laws directly"], correct: 0 },
    { q: "Citizenship by birth is also called:", options: ["Jus soli","Jus sanguinis","Naturalisation","Renunciation"], correct: 0 },
    { q: "The UN was established in:", options: ["1945","1939","1960","1948"], correct: 0 },
    { q: "Rule of law means:", options: ["Everyone is subject to the law","Only citizens obey law","Government is above the law","Military controls law"], correct: 0 },
    { q: "A unitary system of government concentrates power at the:", options: ["Central government","State level","Local level","Regional level"], correct: 0 },
    { q: "Nigeria gained independence in:", options: ["1960","1963","1956","1970"], correct: 0 },
    { q: "The process of removing a president from office is called:", options: ["Impeachment","Recall","Vote of no confidence","Dissolution"], correct: 0 },
    { q: "Indirect democracy is also called:", options: ["Representative democracy","Direct democracy","Liberal democracy","Social democracy"], correct: 0 },
    { q: "How many states are in Nigeria?", options: ["36","30","32","38"], correct: 0 },
    { q: "The judiciary in Nigeria is headed by:", options: ["The Chief Justice of Nigeria","The Attorney General","The Senate President","The President"], correct: 0 },
    { q: "ECOWAS was established to promote:", options: ["Economic integration in West Africa","Military cooperation","Political union","Cultural exchange only"], correct: 0 },
    { q: "A bill becomes law when:", options: ["The President assents to it","The Senate passes it","The public votes on it","The Supreme Court approves it"], correct: 0 },
    { q: "Local government councils in Nigeria are under:", options: ["State governments","The Federal Government","The Presidency","INEC"], correct: 0 },
    { q: "Political parties in Nigeria are registered by:", options: ["INEC","The President","The National Assembly","The Supreme Court"], correct: 0 },
  ],
  geography: [
    { q: "The longest river in Africa is:", options: ["River Nile","River Congo","River Niger","River Zambezi"], correct: 0 },
    { q: "Which type of rock is formed from cooled magma?", options: ["Igneous","Sedimentary","Metamorphic","Limestone"], correct: 0 },
    { q: "The Sahara Desert is located in:", options: ["North Africa","Southern Africa","Central Africa","East Africa"], correct: 0 },
    { q: "The movement of people from rural to urban areas is called:", options: ["Rural-urban migration","Emigration","Immigration","Urbanisation"], correct: 0 },
    { q: "Latitude lines run:", options: ["East to West","North to South","Diagonally","In circles around the poles"], correct: 0 },
    { q: "The International Date Line is at:", options: ["180°","0°","90°N","90°S"], correct: 0 },
    { q: "Nigeria is in which climate zone?", options: ["Tropical","Temperate","Polar","Desert"], correct: 0 },
    { q: "A watershed is:", options: ["A ridge separating drainage basins","A type of waterfall","A flooded plain","An underground water source"], correct: 0 },
    { q: "The main cause of desertification in Nigeria's north is:", options: ["Overgrazing and deforestation","Too much rainfall","Coastal erosion","Volcanic activity"], correct: 0 },
    { q: "Which is Nigeria's major solid mineral?", options: ["Coal","Oil only","Gold","Diamond"], correct: 0 },
    { q: "The capital city of Nigeria is:", options: ["Abuja","Lagos","Kano","Port Harcourt"], correct: 0 },
    { q: "A meander is found in:", options: ["Rivers","Mountains","Deserts","Coastlines"], correct: 0 },
    { q: "The greenhouse effect is caused mainly by:", options: ["CO₂ and other gases trapping heat","Deforestation only","Ozone layer","Acid rain"], correct: 0 },
    { q: "Population density is calculated as:", options: ["Population ÷ Area","Area ÷ Population","Birth rate − Death rate","Total births per year"], correct: 0 },
    { q: "The Tropic of Cancer is at:", options: ["23.5°N","23.5°S","0°","66.5°N"], correct: 0 },
    { q: "An earthquake is measured using a:", options: ["Seismograph","Barometer","Thermometer","Hygrometer"], correct: 0 },
    { q: "The vegetation zone near the equator is:", options: ["Tropical rainforest","Savanna","Desert","Tundra"], correct: 0 },
    { q: "A delta is formed at:", options: ["River mouth","River source","Mountain top","Ocean floor"], correct: 0 },
    { q: "The process by which rock is broken down by weather is:", options: ["Weathering","Erosion","Deposition","Transportation"], correct: 0 },
    { q: "Nigeria's oil is mainly found in:", options: ["Niger Delta","Northern Nigeria","South-West","Lagos"], correct: 0 },
  ],
  accounting: [
    { q: "The accounting equation is:", options: ["Assets = Liabilities + Capital","Assets = Revenue − Expenses","Capital = Assets − Revenue","Liabilities = Assets + Capital"], correct: 0 },
    { q: "A trial balance is prepared to:", options: ["Check arithmetic accuracy of ledger","Prepare budget","Record sales","Calculate profit"], correct: 0 },
    { q: "Depreciation is:", options: ["Reduction in asset value over time","Increase in asset value","A form of income","A liability"], correct: 0 },
    { q: "The book of original entry for credit sales is:", options: ["Sales day book","Cash book","Journal","Purchases day book"], correct: 0 },
    { q: "Goodwill is an example of:", options: ["Intangible asset","Current asset","Liability","Capital"], correct: 0 },
    { q: "Gross profit = Sales −", options: ["Cost of goods sold","All expenses","Net profit","Overhead"], correct: 0 },
    { q: "Which account appears in the balance sheet?", options: ["Capital account","Trading account","Profit & loss account","Revenue account"], correct: 0 },
    { q: "Double-entry bookkeeping means:", options: ["Every transaction affects two accounts","Recording twice","Two cashiers","Two separate ledgers"], correct: 0 },
    { q: "Bank reconciliation is done to:", options: ["Reconcile cash book with bank statement","Prepare payroll","Calculate taxes","Record purchases"], correct: 0 },
    { q: "Accrued expenses are:", options: ["Expenses incurred but not yet paid","Prepaid expenses","Revenue received in advance","Depreciation"], correct: 0 },
    { q: "Which is a current asset?", options: ["Stock/Inventory","Land","Machinery","Goodwill"], correct: 0 },
    { q: "A credit note is issued to:", options: ["A customer for returned goods","A supplier for purchases","The government for taxes","The bank for loans"], correct: 0 },
    { q: "The closing entry for drawings goes to:", options: ["Capital account","Expense account","Revenue account","Liability account"], correct: 0 },
    { q: "Sole trader's profit increases:", options: ["Capital","Liabilities","Assets only","Expenses"], correct: 0 },
    { q: "FIFO stands for:", options: ["First In First Out","Final Invoice For Order","First Invoice From Order","Fixed Interest Financial Output"], correct: 0 },
    { q: "An invoice is a document showing:", options: ["Goods sold and amounts owed","Goods received","Bank balance","Tax paid"], correct: 0 },
    { q: "Net profit = Gross profit −", options: ["Expenses","Cost of goods sold","Capital","Drawings"], correct: 0 },
    { q: "The ledger is used to:", options: ["Classify and summarise transactions","Record original entries","Prepare payroll","File tax returns"], correct: 0 },
    { q: "A debtor is someone who:", options: ["Owes money to the business","The business owes money to","Supplies goods","Manages accounts"], correct: 0 },
    { q: "Which is a fixed asset?", options: ["Motor vehicle","Debtors","Cash","Stock"], correct: 0 },
  ],
  commerce: [
    { q: "Trade that occurs within a country's borders is:", options: ["Home trade","Foreign trade","International trade","Entrepôt trade"], correct: 0 },
    { q: "A cheque is a:", options: ["Negotiable instrument ordering bank payment","Receipt for goods","Invoice","Promissory note"], correct: 0 },
    { q: "The function of an insurance policy is to:", options: ["Spread and cover risk","Generate profit","Save money","Lend money"], correct: 0 },
    { q: "A wholesaler operates:", options: ["Between manufacturer and retailer","Between retailer and consumer","Between bank and customer","Between importer and government"], correct: 0 },
    { q: "Barter is:", options: ["Exchange of goods for goods","Use of currency","Credit transaction","Bank transfer"], correct: 0 },
    { q: "E-commerce refers to:", options: ["Buying and selling via the internet","Electronic bank transfers only","Mobile phone use","Email communication"], correct: 0 },
    { q: "A limited liability company limits loss to:", options: ["Shareholders' investment only","All personal assets","Company assets only","Creditors' assets"], correct: 0 },
    { q: "What is the main purpose of advertising?", options: ["To inform and persuade consumers","To train employees","To manage accounts","To import goods"], correct: 0 },
    { q: "A cooperative society is owned by:", options: ["Its members jointly","The government","A sole trader","Shareholders"], correct: 0 },
    { q: "Bill of lading is a document used in:", options: ["Sea transport of goods","Air transport only","Road transport","Insurance"], correct: 0 },
    { q: "Surplus of a cooperative is called:", options: ["Dividend","Profit","Interest","Commission"], correct: 0 },
    { q: "Demand draft is a type of:", options: ["Banking instrument","Insurance document","Trade document","Business registration"], correct: 0 },
    { q: "Home trade is divided into:", options: ["Wholesale and retail","Import and export","Barter and cash","Domestic and foreign"], correct: 0 },
    { q: "A franchise is:", options: ["License to operate a business under an established brand","A type of tax","Government ownership","A bank loan"], correct: 0 },
    { q: "The document that authorises goods to leave a country is:", options: ["Export licence","Bill of lading","Invoice","Waybill"], correct: 0 },
    { q: "Central bank's main role is:", options: ["Regulating the financial system","Granting loans to individuals","Selling goods","Collecting taxes"], correct: 0 },
    { q: "Hire purchase means:", options: ["Buying by instalments while using the item","Renting permanently","Cash purchase","Lease with no ownership"], correct: 0 },
    { q: "An indent is used in:", options: ["Foreign trade to order goods","Domestic retail","Banking","Insurance claims"], correct: 0 },
    { q: "The chamber of commerce promotes:", options: ["Business interests","Political parties","Religious activities","Sports"], correct: 0 },
    { q: "Consumerism is about:", options: ["Protecting consumer rights","Promoting business","Increasing production","Reducing prices"], correct: 0 },
  ],
  civic: [
    { q: "Human rights are rights every person has:", options: ["By virtue of being human","Only if they are citizens","Only adults have","Only if earned"], correct: 0 },
    { q: "Democracy means rule by:", options: ["The people","The military","The elite","Parliament only"], correct: 0 },
    { q: "The Universal Declaration of Human Rights was adopted in:", options: ["1948","1945","1960","1963"], correct: 0 },
    { q: "Corruption is:", options: ["Abuse of power for personal gain","Paying taxes late","Political disagreement","Election campaign"], correct: 0 },
    { q: "A citizen's most basic responsibility is:", options: ["To obey the law","To vote only","To pay bribes","To join the army"], correct: 0 },
    { q: "EFCC stands for:", options: ["Economic and Financial Crimes Commission","Electoral Financial Control Committee","Emergency Federal Crime Commission","Executive Financial Control Council"], correct: 0 },
    { q: "The right to vote is called:", options: ["Franchise","Liberty","Equality","Justice"], correct: 0 },
    { q: "Rule of law ensures:", options: ["Everyone is equal before the law","Only politicians obey the law","Judges make laws","Police control citizens"], correct: 0 },
    { q: "Which is a civic duty?", options: ["Paying taxes","Bribery","Vandalism","Apathy"], correct: 0 },
    { q: "National values include all EXCEPT:", options: ["Tribalism","Unity","Integrity","Justice"], correct: 0 },
    { q: "The right to education is a:", options: ["Social right","Political right","Civil right","Economic duty"], correct: 0 },
    { q: "Good governance includes:", options: ["Transparency and accountability","Secrecy and nepotism","Military rule","One-party system"], correct: 0 },
    { q: "NAFDAC protects Nigerians from:", options: ["Fake food and drugs","Electoral malpractice","Financial crimes","Environmental pollution"], correct: 0 },
    { q: "Trafficking in persons is a violation of:", options: ["Human rights","Tax laws","Trade laws","Environmental laws"], correct: 0 },
    { q: "A referendum is:", options: ["Direct vote by citizens on a specific issue","Election of a president","Selection of ministers","Party primary"], correct: 0 },
    { q: "Child labour deprives children of:", options: ["Education and rights","Income","Identity","Citizenship"], correct: 0 },
    { q: "Freedom of speech means:", options: ["The right to express opinions without fear","The right to say anything illegal","Freedom from silence","The right to slander"], correct: 0 },
    { q: "The police in Nigeria are under:", options: ["The Federal Government","State governments","Local governments","The Army"], correct: 0 },
    { q: "An independent judiciary means:", options: ["Courts free from political interference","Judges elected by politicians","No lawyers needed","Court decisions can be overruled"], correct: 0 },
    { q: "Civic education promotes:", options: ["Responsible citizenship","Tribalism","Electoral fraud","Apathy"], correct: 0 },
  ],
  further: [
    { q: "If the roots of x² − 5x + k = 0 are equal, k =", options: ["25/4","5","4","10"], correct: 0 },
    { q: "The modulus of the complex number 3 + 4i is:", options: ["5","7","3","4"], correct: 0 },
    { q: "In a geometric progression, if a=2 and r=3, the 4th term is:", options: ["54","18","162","27"], correct: 0 },
    { q: "d/dx (sin x) =", options: ["cos x","−cos x","sin x","−sin x"], correct: 0 },
    { q: "The matrix [[1,0],[0,1]] is called:", options: ["Identity matrix","Zero matrix","Singular matrix","Transpose"], correct: 0 },
    { q: "∫cos x dx =", options: ["sin x + C","−sin x + C","cos x + C","tan x + C"], correct: 0 },
    { q: "The number of ways to arrange 5 items is:", options: ["120","60","20","24"], correct: 0 },
    { q: "log₂ 8 =", options: ["3","2","4","8"], correct: 0 },
    { q: "The sum of an arithmetic progression with a=3, d=2, n=10 is:", options: ["120","100","110","130"], correct: 0 },
    { q: "Which is the conjugate of 2 − 3i?", options: ["2 + 3i","−2 + 3i","2 − 3i","−2 − 3i"], correct: 0 },
    { q: "The determinant of [[2,1],[3,4]] is:", options: ["5","11","8","6"], correct: 0 },
    { q: "The range of f(x) = x² is:", options: ["y ≥ 0","All real numbers","y ≤ 0","0 < y < 1"], correct: 0 },
    { q: "P(A ∪ B) = P(A) + P(B) − P(A ∩ B) is the:", options: ["Addition rule","Multiplication rule","Bayes' theorem","Complement rule"], correct: 0 },
    { q: "The binomial expansion of (1+x)ⁿ when n=3 gives:", options: ["1 + 3x + 3x² + x³","1 + x + x² + x³","1 + 3x + x²","1 + 2x + x²"], correct: 0 },
    { q: "d/dx (eˣ) =", options: ["eˣ","xeˣ⁻¹","eˣ⁻¹","1/eˣ"], correct: 0 },
    { q: "The gradient of a curve at a point is found by:", options: ["Differentiation","Integration","Substitution","Factorisation"], correct: 0 },
    { q: "A² when A = [[1,2],[3,4]] has entry a₁₁ =", options: ["7","5","9","4"], correct: 0 },
    { q: "The nth term of the GP 2, 6, 18... is:", options: ["2 × 3ⁿ⁻¹","2n − 1","3n","2 + (n−1)3"], correct: 0 },
    { q: "sin²x + cos²x =", options: ["1","0","2","sin 2x"], correct: 0 },
    { q: "A function is odd if:", options: ["f(−x) = −f(x)","f(−x) = f(x)","f(x) = 0","f(x) > 0"], correct: 0 },
  ],
  agric: [
    { q: "The process of turning over soil to expose it to the atmosphere is:", options: ["Tillage","Irrigation","Mulching","Pruning"], correct: 0 },
    { q: "Which nutrient is most important for leaf growth?", options: ["Nitrogen","Phosphorus","Potassium","Calcium"], correct: 0 },
    { q: "A loamy soil is best for farming because:", options: ["It has good drainage and water retention","It is purely clay","It is purely sandy","It is waterlogged"], correct: 0 },
    { q: "Crop rotation is practised to:", options: ["Maintain soil fertility and control pests","Increase irrigation","Reduce cost of seeds","Improve machinery"], correct: 0 },
    { q: "The process of removing excess water from farmland is:", options: ["Drainage","Irrigation","Flooding","Mulching"], correct: 0 },
    { q: "Which animal disease is caused by a virus?", options: ["Rinderpest","Anthrax","Brucellosis","Mastitis"], correct: 0 },
    { q: "Cassava is propagated by:", options: ["Stem cuttings","Seeds","Bulbs","Grafting"], correct: 0 },
    { q: "The farmer who grows crops for personal consumption is doing:", options: ["Subsistence farming","Commercial farming","Mixed farming","Intensive farming"], correct: 0 },
    { q: "Photosynthesis requires:", options: ["Sunlight, CO₂, and water","Nitrogen and oxygen only","Soil nutrients only","Darkness and water"], correct: 0 },
    { q: "The incubation period for poultry eggs is:", options: ["21 days","14 days","28 days","30 days"], correct: 0 },
    { q: "Which is a leguminous crop?", options: ["Groundnut","Maize","Cassava","Yam"], correct: 0 },
    { q: "Afforestation means:", options: ["Planting trees on bare land","Cutting down trees","Burning forests","Overgrazing"], correct: 0 },
    { q: "Humus is:", options: ["Decomposed organic matter in soil","A type of fertiliser","A soil pest","A water source"], correct: 0 },
    { q: "The main function of the root is:", options: ["Absorb water and anchorage","Photosynthesis","Reproduction","Transpiration"], correct: 0 },
    { q: "An insecticide is used to control:", options: ["Insects","Weeds","Fungi","Bacteria"], correct: 0 },
    { q: "Which is a cereal crop?", options: ["Maize","Tomato","Groundnut","Soybean"], correct: 0 },
    { q: "Erosion control method using plants along slopes is:", options: ["Contour planting","Strip cropping","Mulching","Ridging"], correct: 0 },
    { q: "Aquaculture is the farming of:", options: ["Fish and aquatic organisms","Pigs","Chickens","Goats"], correct: 0 },
    { q: "NPK fertiliser provides:", options: ["Nitrogen, Phosphorus, Potassium","Nitrogen, Protein, Kelp","Natural Plant Killer","None of the above"], correct: 0 },
    { q: "A cash crop is grown mainly for:", options: ["Sale and export","Personal consumption","Animal feed","Decoration"], correct: 0 },
  ],
  cs: [
    { q: "CPU stands for:", options: ["Central Processing Unit","Computer Programming Unit","Central Programme Utility","Core Processing Unit"], correct: 0 },
    { q: "Binary uses how many digits?", options: ["2","8","10","16"], correct: 0 },
    { q: "10 in decimal is ___ in binary:", options: ["1010","1100","1001","1011"], correct: 0 },
    { q: "RAM is:", options: ["Temporary memory","Permanent storage","A type of CPU","An output device"], correct: 0 },
    { q: "Which is an input device?", options: ["Keyboard","Monitor","Printer","Speaker"], correct: 0 },
    { q: "HTML stands for:", options: ["HyperText Markup Language","High Text Making Language","Hyper Transfer Markup Link","HyperText Machine Language"], correct: 0 },
    { q: "A bug in programming refers to:", options: ["An error in code","A virus","A keyboard shortcut","A data type"], correct: 0 },
    { q: "Which is NOT a programming language?", options: ["Microsoft Word","Python","Java","C++"], correct: 0 },
    { q: "The internet uses ___ to communicate:", options: ["TCP/IP","HTML only","Wi-Fi only","Bluetooth"], correct: 0 },
    { q: "In a spreadsheet, =SUM(A1:A5) adds:", options: ["All values from A1 to A5","Only A1 and A5","Average of A1 to A5","The largest value"], correct: 0 },
    { q: "ROM stands for:", options: ["Read Only Memory","Random Output Memory","Readable Open Memory","Read On Memory"], correct: 0 },
    { q: "Which is an operating system?", options: ["Windows","Microsoft Word","Google Chrome","Photoshop"], correct: 0 },
    { q: "A database is used to:", options: ["Store and retrieve organised data","Browse the internet","Play games","Edit images"], correct: 0 },
    { q: "Phishing is:", options: ["A cyber attack to steal information","A type of software","A programming technique","A network protocol"], correct: 0 },
    { q: "1 byte = ___ bits:", options: ["8","4","16","2"], correct: 0 },
    { q: "An algorithm is:", options: ["A step-by-step solution to a problem","A programming language","A computer virus","A type of hardware"], correct: 0 },
    { q: "USB stands for:", options: ["Universal Serial Bus","United Software Bus","Universal System Board","Unified Serial Base"], correct: 0 },
    { q: "Which device stores data permanently?", options: ["Hard disk","RAM","Cache","Register"], correct: 0 },
    { q: "WYSIWYG means:", options: ["What You See Is What You Get","Write Your Script In Word Graphic","When You Save It Works Good","What Your System Is Working On Get"], correct: 0 },
    { q: "A LAN covers:", options: ["A small local area like a building","A whole country","The entire internet","A continent"], correct: 0 },
  ],
  crs: [
    { q: "The first book of the Bible is:", options: ["Genesis","Exodus","Revelation","Psalms"], correct: 0 },
    { q: "Jesus was born in:", options: ["Bethlehem","Jerusalem","Nazareth","Galilee"], correct: 0 },
    { q: "The Ten Commandments were given to Moses at:", options: ["Mount Sinai","Mount Zion","River Jordan","The Red Sea"], correct: 0 },
    { q: "The first miracle of Jesus was:", options: ["Turning water to wine at Cana","Feeding 5000","Walking on water","Raising Lazarus"], correct: 0 },
    { q: "Who wrote most of the New Testament epistles?", options: ["Paul","Peter","John","James"], correct: 0 },
    { q: "The Sermon on the Mount is found in:", options: ["Matthew 5–7","Mark 1","Luke 10","John 3"], correct: 0 },
    { q: "Joseph was sold into slavery by his:", options: ["Brothers","Father","Friends","Enemies"], correct: 0 },
    { q: "The Holy Spirit descended on the disciples at:", options: ["Pentecost","Christmas","Easter","Passover"], correct: 0 },
    { q: "King David killed which Philistine giant?", options: ["Goliath","Saul","Samson","Eli"], correct: 0 },
    { q: "The parable of the Prodigal Son teaches:", options: ["Forgiveness and repentance","Hard work","Prayer","Tithing"], correct: 0 },
    { q: "Jesus had how many disciples?", options: ["12","7","10","15"], correct: 0 },
    { q: "The greatest commandment according to Jesus is:", options: ["Love God and your neighbour","Do not steal","Honour the Sabbath","Do not lie"], correct: 0 },
    { q: "Noah built an ark because:", options: ["God commanded a flood","He loved the sea","He was a fisherman","God asked him to travel"], correct: 0 },
    { q: "Saul of Tarsus was converted on the road to:", options: ["Damascus","Jerusalem","Jericho","Antioch"], correct: 0 },
    { q: "The Book of Psalms contains how many chapters?", options: ["150","100","120","200"], correct: 0 },
    { q: "Jesus was baptised by:", options: ["John the Baptist","Peter","Paul","Philip"], correct: 0 },
    { q: "The fruit of the Spirit listed in Galatians includes:", options: ["Love, joy, peace","Power, wealth, fame","Speed, strength, courage","Faith, hope, charity"], correct: 0 },
    { q: "Abraham was originally from:", options: ["Ur of the Chaldeans","Canaan","Egypt","Babylon"], correct: 0 },
    { q: "The last book of the Bible is:", options: ["Revelation","Acts","Malachi","Hebrews"], correct: 0 },
    { q: "The Lord's Prayer begins with:", options: ["Our Father in heaven","Hail Mary","Blessed are the meek","In the beginning"], correct: 0 },
  ],
  history: [
    { q: "The Berlin Conference of 1884–85 was about:", options: ["Partition of Africa among European powers","End of slavery","African independence","Trade between Africa and Europe"], correct: 0 },
    { q: "Who led the Zulu resistance against the British?", options: ["King Cetshwayo","Shaka Zulu","Mzilikazi","Lobengula"], correct: 0 },
    { q: "The slave trade was officially abolished in Britain in:", options: ["1807","1833","1865","1900"], correct: 0 },
    { q: "Nigeria's first indigenous Governor-General was:", options: ["Nnamdi Azikiwe","Obafemi Awolowo","Tafawa Balewa","Ahmadu Bello"], correct: 0 },
    { q: "The Sokoto Caliphate was founded by:", options: ["Usman dan Fodio","Muhammadu Bello","Attahiru I","Yunfa"], correct: 0 },
    { q: "World War I started in:", options: ["1914","1939","1918","1900"], correct: 0 },
    { q: "The Organisation of African Unity (OAU) was founded in:", options: ["1963","1945","1960","1970"], correct: 0 },
    { q: "The first Nigerian civil war lasted from:", options: ["1967–1970","1960–1963","1980–1983","1993–1996"], correct: 0 },
    { q: "The Magna Carta was signed in:", options: ["1215","1066","1492","1776"], correct: 0 },
    { q: "Colonialism in Nigeria officially ended in:", options: ["1960","1956","1963","1970"], correct: 0 },
    { q: "Who was the first Prime Minister of Nigeria?", options: ["Tafawa Balewa","Obafemi Awolowo","Nnamdi Azikiwe","Ahmadu Bello"], correct: 0 },
    { q: "The apartheid system was practised in:", options: ["South Africa","Zimbabwe","Kenya","Namibia"], correct: 0 },
    { q: "The American Declaration of Independence was in:", options: ["1776","1789","1865","1800"], correct: 0 },
    { q: "The Cold War was mainly between:", options: ["USA and USSR","Britain and France","Germany and Japan","China and India"], correct: 0 },
    { q: "Ancient Egypt was built along the:", options: ["River Nile","River Congo","River Niger","River Zambezi"], correct: 0 },
    { q: "The French Revolution began in:", options: ["1789","1776","1830","1848"], correct: 0 },
    { q: "Who discovered sea route to India via Cape of Good Hope?", options: ["Vasco da Gama","Christopher Columbus","Ferdinand Magellan","Bartholomeu Dias"], correct: 0 },
    { q: "The UN was founded after which war?", options: ["World War II","World War I","Korean War","Vietnam War"], correct: 0 },
    { q: "Emancipation of slaves in the USA occurred under:", options: ["Abraham Lincoln","George Washington","Thomas Jefferson","Franklin Roosevelt"], correct: 0 },
    { q: "The 'scramble for Africa' refers to:", options: ["European colonisation of Africa","African independence movements","Trade competition between African states","Slave trade"], correct: 0 },
  ],
  french: [
    { q: "How do you say 'Hello' in French?", options: ["Bonjour","Au revoir","Merci","S'il vous plaît"], correct: 0 },
    { q: "'Je m'appelle' means:", options: ["My name is","I am going","How are you","Thank you"], correct: 0 },
    { q: "The French word for 'school' is:", options: ["École","Maison","Livre","Classe"], correct: 0 },
    { q: "Which is a correct French greeting for the evening?", options: ["Bonsoir","Bonjour","Bonne nuit","Salut"], correct: 0 },
    { q: "'Merci beaucoup' means:", options: ["Thank you very much","Good morning","Please","Goodbye"], correct: 0 },
    { q: "The plural of 'le livre' (the book) is:", options: ["les livres","les livre","le livres","la livres"], correct: 0 },
    { q: "Conjugate 'être' (to be) for 'nous': nous ___", options: ["sommes","êtes","sont","suis"], correct: 0 },
    { q: "'Comment allez-vous?' means:", options: ["How are you?","Where are you going?","What is your name?","How old are you?"], correct: 0 },
    { q: "The French word for 'water' is:", options: ["L'eau","Le feu","Le pain","La pomme"], correct: 0 },
    { q: "'Je ne parle pas' means:", options: ["I do not speak","I am not there","I cannot walk","I don't want"], correct: 0 },
    { q: "The number 'quatre-vingts' in English is:", options: ["80","70","90","60"], correct: 0 },
    { q: "The feminine of 'bon' is:", options: ["bonne","bonn","bons","bon"], correct: 0 },
    { q: "Which is the French word for 'friend'?", options: ["Ami","Ennemi","Frère","Voisin"], correct: 0 },
    { q: "Which preposition means 'in' for cities in French?", options: ["à","de","en","sur"], correct: 0 },
    { q: "'Il fait chaud' means:", options: ["It is hot","It is raining","It is cold","It is cloudy"], correct: 0 },
    { q: "How do you say 'I eat' in French?", options: ["Je mange","Je bois","Je parle","Je lis"], correct: 0 },
    { q: "The days of the week in French start with:", options: ["Lundi","Mardi","Dimanche","Samedi"], correct: 0 },
    { q: "'Où est la bibliothèque?' asks for:", options: ["The location of the library","The price of a book","Directions to school","A person's name"], correct: 0 },
    { q: "The French definite article for masculine nouns is:", options: ["Le","La","Les","Un"], correct: 0 },
    { q: "'J'ai faim' means:", options: ["I am hungry","I am tired","I am cold","I am happy"], correct: 0 },
  ],
  marketing: [
    { q: "The 4Ps of marketing are:", options: ["Product, Price, Place, Promotion","People, Price, Place, Process","Product, People, Plan, Profit","Price, Product, Planning, Publicity"], correct: 0 },
    { q: "Market segmentation means:", options: ["Dividing the market into distinct groups","Selling in all markets","Pricing products lower","Promoting to everyone"], correct: 0 },
    { q: "A USP stands for:", options: ["Unique Selling Proposition","Universal Sales Plan","United Selling Price","Unique Service Plan"], correct: 0 },
    { q: "Branding helps a product to:", options: ["Stand out and build customer loyalty","Reduce production cost","Eliminate competition","Avoid advertising"], correct: 0 },
    { q: "Which is a pull marketing strategy?", options: ["Advertising to consumers to demand from retailers","Pushing products through distributors","Cold calling","Direct door-to-door sales"], correct: 0 },
    { q: "Market research is used to:", options: ["Gather information about consumers and markets","Train salespeople","Set company budgets","Register a business"], correct: 0 },
    { q: "Price skimming means:", options: ["Starting with a high price and lowering over time","Starting with a low price","Keeping the same price always","Pricing based on competitors only"], correct: 0 },
    { q: "E-marketing uses:", options: ["The internet and digital technology","Traditional media only","Door-to-door sales","Print adverts only"], correct: 0 },
    { q: "A sales promotion may include:", options: ["Discounts, coupons and free samples","Only TV ads","News releases","Customer service only"], correct: 0 },
    { q: "CRM stands for:", options: ["Customer Relationship Management","Company Revenue Management","Central Resource Marketing","Consumer Research Method"], correct: 0 },
    { q: "Distribution channel refers to:", options: ["The route a product takes from producer to consumer","The marketing budget","Pricing decisions","Advertising media"], correct: 0 },
    { q: "Penetration pricing involves:", options: ["Setting a low initial price to gain market share","Charging the highest possible price","Matching competitors exactly","Selling at cost price"], correct: 0 },
    { q: "A product life cycle has how many main stages?", options: ["4","3","5","6"], correct: 0 },
    { q: "An oligopoly is a market with:", options: ["Few large sellers","One seller","Many small sellers","No sellers"], correct: 0 },
    { q: "Word-of-mouth marketing is also called:", options: ["Viral marketing","Guerrilla marketing","Direct marketing","Indirect marketing"], correct: 0 },
    { q: "SWOT analysis examines:", options: ["Strengths, Weaknesses, Opportunities, Threats","Sales, Wages, Output, Trade","Supply, Wants, Options, Target","Systems, Work, Operations, Training"], correct: 0 },
    { q: "Packaging serves which function?", options: ["Protection, identification and promotion","Only protection","Only promotion","Only decoration"], correct: 0 },
    { q: "B2B means:", options: ["Business to Business","Business to Bank","Brand to Brand","Buyer to Broker"], correct: 0 },
    { q: "The growth stage of a product means:", options: ["Sales are rapidly increasing","Product is new","Sales are declining","Product is being discontinued"], correct: 0 },
    { q: "A loss leader is:", options: ["A product priced below cost to attract customers","A failed product","A charity donation","A market leader's rival"], correct: 0 },
  ],
  entrepren: [
    { q: "An entrepreneur is someone who:", options: ["Organises resources to start a business and bears risk","Only works for others","Studies economics","Manages a government agency"], correct: 0 },
    { q: "A business plan includes all EXCEPT:", options: ["Personal diary entries","Market analysis","Financial projections","Business objectives"], correct: 0 },
    { q: "SME stands for:", options: ["Small and Medium Enterprises","State Management Enterprise","Supply Management Entity","Small Market Economics"], correct: 0 },
    { q: "Seed capital is money used to:", options: ["Start a new business idea","Expand an existing business","Pay salaries","Advertise products"], correct: 0 },
    { q: "A sole proprietorship is owned by:", options: ["One person","Two partners","Shareholders","The government"], correct: 0 },
    { q: "The break-even point is where:", options: ["Total revenue equals total cost","Profit is at maximum","Sales are lowest","Cost exceeds revenue"], correct: 0 },
    { q: "Innovation in entrepreneurship means:", options: ["Creating new or improved products/services","Copying existing businesses","Avoiding competition","Reducing prices only"], correct: 0 },
    { q: "Cash flow is:", options: ["Movement of money in and out of a business","Annual profit","Business valuation","Tax paid"], correct: 0 },
    { q: "Franchise means:", options: ["Operating under an established brand's licence","Starting a new brand","Government contract","A type of loan"], correct: 0 },
    { q: "Which is a source of business finance?", options: ["Bank loan","JAMB score","University degree","Government vote"], correct: 0 },
    { q: "Risk in business refers to:", options: ["Uncertainty and possibility of loss","Guaranteed profit","High sales","No competition"], correct: 0 },
    { q: "Target market means:", options: ["Specific group of customers a business aims to serve","All possible customers","Only wealthy customers","International customers"], correct: 0 },
    { q: "A startup is:", options: ["A newly established business","An old business","A government agency","A charity"], correct: 0 },
    { q: "Working capital is:", options: ["Current assets minus current liabilities","Total assets","Fixed assets only","Long-term loans"], correct: 0 },
    { q: "Gross profit = Revenue − ___:", options: ["Cost of goods sold","All expenses","Taxes","Salaries"], correct: 0 },
    { q: "A cooperative is owned by:", options: ["Its members jointly","One person","The government","Shareholders only"], correct: 0 },
    { q: "Networking in business means:", options: ["Building relationships with people who can help your business","Using the internet only","Connecting computers","Advertising online"], correct: 0 },
    { q: "An exit strategy is:", options: ["A plan for how to leave or sell a business","A way to fire employees","A tax avoidance plan","A marketing strategy"], correct: 0 },
    { q: "The key challenge of entrepreneurship is:", options: ["Managing risk and uncertainty","Getting a good salary","Working 9 to 5","Avoiding customers"], correct: 0 },
    { q: "NAFDAC regulates:", options: ["Food and drug products","Financial crimes","Electoral processes","Land use"], correct: 0 },
  ],
  health: [
    { q: "The recommended daily water intake for adults is approximately:", options: ["2 litres","0.5 litres","5 litres","1 litre"], correct: 0 },
    { q: "Malaria is transmitted by:", options: ["Female Anopheles mosquito","Housefly","Tsetse fly","Male mosquito"], correct: 0 },
    { q: "BMI stands for:", options: ["Body Mass Index","Body Muscle Indicator","Bone Mass Index","Body Measurement Index"], correct: 0 },
    { q: "HIV is transmitted through:", options: ["Blood, sexual contact and breastfeeding","Mosquito bites","Touching an infected person","Drinking water"], correct: 0 },
    { q: "Which disease is prevented by the BCG vaccine?", options: ["Tuberculosis","Malaria","Polio","Measles"], correct: 0 },
    { q: "Personal hygiene includes all EXCEPT:", options: ["Eating a classmate's food without asking","Bathing regularly","Brushing teeth","Washing hands"], correct: 0 },
    { q: "Obesity increases the risk of:", options: ["Diabetes, heart disease and hypertension","Only dental problems","Only skin disease","None of the above"], correct: 0 },
    { q: "First aid for a burn includes:", options: ["Cool with running water for 10–20 minutes","Apply butter or oil","Pop any blisters","Ignore small burns"], correct: 0 },
    { q: "Carbohydrates are mainly used for:", options: ["Energy","Building muscles","Forming bones","Carrying oxygen"], correct: 0 },
    { q: "The immune system protects the body from:", options: ["Infections and diseases","Gravity","Heat","Sound"], correct: 0 },
    { q: "Antibiotics are used to treat:", options: ["Bacterial infections","Viral infections","Fungal infections","All infections"], correct: 0 },
    { q: "STIs are transmitted through:", options: ["Sexual contact","Touching","Coughing","Sharing food"], correct: 0 },
    { q: "The normal body temperature is:", options: ["37°C","35°C","40°C","32°C"], correct: 0 },
    { q: "Dehydration occurs when:", options: ["Body loses more water than it takes in","Body gains water","Temperature is normal","Blood sugar is high"], correct: 0 },
    { q: "Which vitamin is found in citrus fruits?", options: ["Vitamin C","Vitamin D","Vitamin A","Vitamin K"], correct: 0 },
    { q: "Exercise is important for:", options: ["Physical fitness and mental health","Weight gain only","Disease spread","Fatigue"], correct: 0 },
    { q: "Dental caries (tooth decay) is caused by:", options: ["Bacteria breaking down sugar","Excess brushing","Too much water","Eating vegetables"], correct: 0 },
    { q: "The organ responsible for pumping blood is:", options: ["Heart","Lung","Kidney","Liver"], correct: 0 },
    { q: "Drug abuse refers to:", options: ["Using drugs in ways not medically intended","Taking prescribed medication","Buying from a pharmacy","Avoiding drugs completely"], correct: 0 },
    { q: "Cholera is mainly spread through:", options: ["Contaminated water and food","Mosquitoes","Air","Skin contact"], correct: 0 },
  ],
  homeeco: [
    { q: "The main nutrient found in meat and eggs is:", options: ["Protein","Carbohydrate","Fat","Vitamins"], correct: 0 },
    { q: "Weaning means:", options: ["Gradually introducing solid food to infants","Breast-feeding only","Stopping food intake","Feeding adults"], correct: 0 },
    { q: "Which fibre is natural?", options: ["Cotton","Nylon","Polyester","Acrylic"], correct: 0 },
    { q: "A balanced diet contains:", options: ["All classes of food in the right proportions","Only protein and carbohydrates","Only vitamins and minerals","High fat and sugar"], correct: 0 },
    { q: "Laundering clothes means:", options: ["Washing and finishing of fabrics","Buying new clothes","Sewing clothes","Ironing only"], correct: 0 },
    { q: "Calorie is a unit of:", options: ["Energy in food","Protein content","Fibre content","Water content"], correct: 0 },
    { q: "The function of the kitchen knife is:", options: ["Cutting and slicing food","Measuring food","Mixing food","Cooking food"], correct: 0 },
    { q: "Iron deficiency causes:", options: ["Anaemia","Scurvy","Rickets","Kwashiorkor"], correct: 0 },
    { q: "First aid for choking includes:", options: ["Back blows and abdominal thrusts","Giving water","Applying ointment","Resting quietly"], correct: 0 },
    { q: "A food allergy is:", options: ["Body's immune reaction to a specific food","A food preference","Indigestion","Food poisoning"], correct: 0 },
    { q: "The principle of steaming food preserves:", options: ["Nutrients better than boiling","Less nutrients","No nutrients","Only water"], correct: 0 },
    { q: "Cross-contamination in the kitchen means:", options: ["Transfer of bacteria from one food to another","Cooking two foods together","Using the same recipe","Sharing cooking utensils"], correct: 0 },
    { q: "Refrigeration preserves food by:", options: ["Slowing bacterial growth","Killing all bacteria","Adding preservatives","Heating food"], correct: 0 },
    { q: "Vitamin D deficiency causes:", options: ["Rickets","Scurvy","Night blindness","Beriberi"], correct: 0 },
    { q: "The correct order of family life stages is:", options: ["Birth → Childhood → Adolescence → Adulthood → Old age","Birth → Adulthood → Childhood","Adulthood → Birth → Childhood","Childhood → Birth → Adolescence"], correct: 0 },
    { q: "A sewing machine is used for:", options: ["Joining fabric pieces","Cutting fabric","Washing fabric","Printing on fabric"], correct: 0 },
    { q: "Consumer education teaches people to:", options: ["Make informed purchasing decisions","Produce goods","Start businesses","Avoid shopping"], correct: 0 },
    { q: "Breast milk is recommended for babies up to:", options: ["6 months exclusively","2 weeks","1 year exclusively","3 months only"], correct: 0 },
    { q: "Which cooking method uses dry heat in an enclosed space?", options: ["Baking","Boiling","Steaming","Frying"], correct: 0 },
    { q: "Kwashiorkor is caused by deficiency of:", options: ["Protein","Vitamin C","Carbohydrate","Calcium"], correct: 0 },
  ],
  music: [
    { q: "The musical alphabet consists of how many notes?", options: ["7","5","12","8"], correct: 0 },
    { q: "A crotchet (quarter note) receives how many beats?", options: ["1","2","4","0.5"], correct: 0 },
    { q: "What does 'forte' (f) mean in music?", options: ["Loud","Soft","Medium","Slow"], correct: 0 },
    { q: "A treble clef is also called:", options: ["G clef","F clef","C clef","Bass clef"], correct: 0 },
    { q: "The lowest male voice is called:", options: ["Bass","Tenor","Baritone","Alto"], correct: 0 },
    { q: "How many semitones are in an octave?", options: ["12","7","8","10"], correct: 0 },
    { q: "A scale with all tones and semitones is:", options: ["Chromatic scale","Major scale","Minor scale","Pentatonic scale"], correct: 0 },
    { q: "'Adagio' means playing:", options: ["Slowly","Very fast","Loudly","Softly"], correct: 0 },
    { q: "Which instrument is in the percussion family?", options: ["Drums","Violin","Flute","Trumpet"], correct: 0 },
    { q: "Jùjú music originated in which part of Nigeria?", options: ["Yoruba South-West","Igbo South-East","Hausa North","Niger Delta"], correct: 0 },
    { q: "A minim (half note) lasts:", options: ["2 beats","1 beat","4 beats","3 beats"], correct: 0 },
    { q: "The time signature 4/4 means:", options: ["4 quarter-note beats per bar","4 minims per bar","4 bars total","4 semibrieves"], correct: 0 },
    { q: "Highlife music is associated with:", options: ["West Africa (Ghana and Nigeria)","East Africa","South Africa","North Africa"], correct: 0 },
    { q: "'Piano' as a dynamic marking means:", options: ["Soft","Loud","Medium","Very loud"], correct: 0 },
    { q: "Which voice type is the highest female voice?", options: ["Soprano","Alto","Mezzo-soprano","Contralto"], correct: 0 },
    { q: "A chord is:", options: ["Three or more notes played together","A single note","A musical symbol","A time signature"], correct: 0 },
    { q: "Afrobeats is closely associated with:", options: ["Fela Kuti and modern Nigerian artists","Classical composers","European folk music","South African jazz"], correct: 0 },
    { q: "The symbol # in music means:", options: ["Sharp — raise the note by a semitone","Flat — lower the note","Natural","Rest"], correct: 0 },
    { q: "A semibreve (whole note) lasts:", options: ["4 beats","2 beats","1 beat","8 beats"], correct: 0 },
    { q: "An interval of 5 notes is called a:", options: ["Perfect fifth","Major third","Octave","Minor seventh"], correct: 0 },
  ],
  technical: [
    { q: "A scale drawing shows an object:", options: ["Proportionally smaller or larger than real size","Exactly real size only","Without dimensions","In 3D only"], correct: 0 },
    { q: "The drawing instrument used to measure angles is:", options: ["Protractor","Compass","Set square","Ruler"], correct: 0 },
    { q: "Isometric drawing shows an object in:", options: ["Three dimensions at 30° angles","Two dimensions only","Plan view only","Side view only"], correct: 0 },
    { q: "A solid line on a technical drawing represents:", options: ["Visible edges","Hidden edges","Centre lines","Dimension lines"], correct: 0 },
    { q: "Orthographic projection shows:", options: ["Multiple views (front, top, side) on a flat surface","One 3D view","Only the front view","Only the top view"], correct: 0 },
    { q: "The title block on a drawing contains:", options: ["Scale, title, date, name","Only the title","Only dimensions","Just the date"], correct: 0 },
    { q: "A regular hexagon has how many sides?", options: ["6","5","7","8"], correct: 0 },
    { q: "A dashed line on a drawing represents:", options: ["Hidden features","Visible edges","Centre lines","Dimension lines"], correct: 0 },
    { q: "Bisecting a line means:", options: ["Dividing it into two equal parts","Extending the line","Copying the line","Measuring the line"], correct: 0 },
    { q: "The compass is used for:", options: ["Drawing circles and arcs","Measuring angles","Drawing straight lines","Measuring lengths"], correct: 0 },
    { q: "A plan view is also called:", options: ["Top/bird's-eye view","Front elevation","Side elevation","Isometric view"], correct: 0 },
    { q: "In first-angle projection, the front view is:", options: ["Placed top-left and side view placed to the left","Side view to the right","Top view below","All views random"], correct: 0 },
    { q: "An ellipse is the shape seen when a cylinder is drawn in:", options: ["Isometric projection","Orthographic projection","Plan view","Cross-section"], correct: 0 },
    { q: "The scale 1:50 means:", options: ["1 unit on paper = 50 units in real life","50 mm on paper = 1 mm real","Object is 50× drawn size","Drawing is full size"], correct: 0 },
    { q: "Hatching on a technical drawing indicates:", options: ["A cross-section of material","The border","A hidden edge","A measurement"], correct: 0 },
    { q: "Which pencil grade gives the darkest line?", options: ["4B","HB","4H","H"], correct: 0 },
    { q: "A set square is used to draw:", options: ["Angles of 45° and 30°/60°","Only straight lines","Only curves","Circles"], correct: 0 },
    { q: "The term 'elevation' in drawing means:", options: ["A view of a vertical surface","A plan view","A 3D view","A cross-section"], correct: 0 },
    { q: "Freehand sketching is done:", options: ["Without drawing instruments","With all instruments","Using only rulers","Only on computers"], correct: 0 },
    { q: "A frustum is:", options: ["A cone or pyramid with the top removed","A type of cylinder","A flat polygon","A type of prism"], correct: 0 },
  ],
  data: [
    { q: "A spreadsheet organises data in:", options: ["Rows and columns","Paragraphs","Slides","Layers"], correct: 0 },
    { q: "In Microsoft Excel, a cell reference 'B3' refers to:", options: ["Column B, Row 3","Row B, Column 3","Block 3","Batch B3"], correct: 0 },
    { q: "A database management system (DBMS) is used to:", options: ["Store, retrieve and manage data","Browse the internet","Create presentations","Edit photos"], correct: 0 },
    { q: "Which is NOT a field data type in a database?", options: ["Paragraph style","Text","Number","Date/Time"], correct: 0 },
    { q: "Mail merge is a feature used to:", options: ["Create personalised letters from a database","Send emails only","Merge two Word documents","Combine spreadsheets"], correct: 0 },
    { q: "A primary key in a database:", options: ["Uniquely identifies each record","Contains the most data","Is the first column always","Stores images"], correct: 0 },
    { q: "The formula =AVERAGE(C1:C10) calculates:", options: ["The mean of C1 to C10","The sum","The highest value","The count"], correct: 0 },
    { q: "Which is a word processing software?", options: ["Microsoft Word","Microsoft Excel","Microsoft PowerPoint","MySQL"], correct: 0 },
    { q: "Data validation in a spreadsheet:", options: ["Controls what data can be entered in a cell","Formats data automatically","Sorts data","Deletes duplicates"], correct: 0 },
    { q: "A relational database stores data in:", options: ["Tables linked by relationships","One large file","Paragraphs","Slides"], correct: 0 },
    { q: "Ctrl + C is a keyboard shortcut for:", options: ["Copy","Cut","Paste","Close"], correct: 0 },
    { q: "A query in a database is used to:", options: ["Search and retrieve specific data","Delete records","Add new tables","Format the database"], correct: 0 },
    { q: "Saving a file with a new name uses:", options: ["Save As","Save","Export","Print"], correct: 0 },
    { q: "Which file format is used for spreadsheets?", options: [".xlsx",".docx",".pptx",".mp3"], correct: 0 },
    { q: "In a table, a row is also called a:", options: ["Record","Field","Cell","Query"], correct: 0 },
    { q: "A pie chart shows data as:", options: ["Proportional segments of a circle","Bars of different heights","A line over time","Scatter points"], correct: 0 },
    { q: "The internet uses ___ protocol for data transfer:", options: ["HTTP","SMTP","FTP","All of the above"], correct: 3 },
    { q: "Sorting data alphabetically arranges it:", options: ["From A to Z (ascending)","From Z to A only","By number first","Randomly"], correct: 0 },
    { q: "A template in a word processor is:", options: ["A pre-formatted document design","A new blank page","A table","A formula"], correct: 0 },
    { q: "Filtering data in a spreadsheet:", options: ["Shows only rows matching a condition","Deletes unwanted rows","Colours cells","Sorts alphabetically"], correct: 0 },
  ],
  finacct: [
    { q: "Partnership appropriation account distributes:", options: ["Net profit among partners","Gross profit","Assets","Liabilities"], correct: 0 },
    { q: "Goodwill in a partnership arises when:", options: ["A new partner joins or old partner leaves","Sales increase","Assets are purchased","The business expands"], correct: 0 },
    { q: "Shares issued at more than nominal value are at:", options: ["Premium","Discount","Par value","Market value"], correct: 0 },
    { q: "Debentures are a form of:", options: ["Long-term loan to a company","Equity capital","Current liability","Retained profit"], correct: 0 },
    { q: "The current ratio measures:", options: ["Ability to pay short-term debts","Profitability","Long-term solvency","Asset turnover"], correct: 0 },
    { q: "Retained earnings appear in:", options: ["The balance sheet under equity","The income statement as revenue","Current liabilities","Fixed assets"], correct: 0 },
    { q: "Depreciation is charged on:", options: ["Fixed assets","Current assets","Liabilities","Revenue"], correct: 0 },
    { q: "A limited company's shareholders have:", options: ["Limited liability","Unlimited liability","Joint liability","No liability"], correct: 0 },
    { q: "Interest on capital in a partnership is:", options: ["Credited to the partner's capital account","Debited to revenue","Added to sales","Deducted from expenses"], correct: 0 },
    { q: "The acid test ratio excludes:", options: ["Stock/Inventory from current assets","Cash","Debtors","Creditors"], correct: 0 },
    { q: "A company's authorised share capital is:", options: ["Maximum shares it can issue","Shares already issued","Market capitalisation","Annual profit"], correct: 0 },
    { q: "Profit and loss appropriation account is prepared for:", options: ["Partnerships and companies","Sole traders","Charities","Government agencies"], correct: 0 },
    { q: "Which is a revenue expenditure?", options: ["Repairs to machinery","Purchase of new machinery","Extension to a building","Purchase of vehicles"], correct: 0 },
    { q: "A bonus issue of shares is also called:", options: ["Capitalisation issue / Scrip issue","Rights issue","IPO","Preference shares"], correct: 0 },
    { q: "The statement of financial position is another name for:", options: ["Balance sheet","Income statement","Cash flow statement","Trial balance"], correct: 0 },
    { q: "Return on capital employed (ROCE) measures:", options: ["Efficiency of using capital to generate profit","Liquidity","Asset value","Cash flow"], correct: 0 },
    { q: "Preference shares receive dividends:", options: ["Before ordinary shareholders","After ordinary shareholders","Only if profit is high","Never"], correct: 0 },
    { q: "In partnership, interest on drawings is:", options: ["Debited to the partner","Credited to the partner","Added to gross profit","Deducted from liabilities"], correct: 0 },
    { q: "Revaluation of assets in a partnership is done to:", options: ["Reflect current market values fairly","Increase liabilities","Reduce tax","Attract loans"], correct: 0 },
    { q: "The formula for gearing ratio is:", options: ["Debt ÷ Equity × 100","Profit ÷ Revenue","Assets ÷ Liabilities","Sales ÷ Capital"], correct: 0 },
  ],
  yoruba: [
    { q: "Ede Yoruba jẹ ede ti awọn ènìyàn ______ sọ.", options: ["Guusu-Iwọ-Oòrùn Naijiria","Ariwa Naijiria","Ìlà-Oòrùn Naijiria","Ghana"], correct: 0 },
    { q: "Àpòjùwe nínú ede Yoruba ń ṣàpèjúwe:", options: ["Orúkọ","Ìṣe","Àfọkànsìn","Àṣeyọrí"], correct: 0 },
    { q: "Ọ̀rọ̀ àṣàrò nínú ewì Yoruba ni:", options: ["Oriki","Ìtan","Àkókò","Àgọ"], correct: 0 },
    { q: "Nínú ede Yoruba, ẹyọ ọrọ mẹta tó jẹ àkọsílẹ̀ ni:", options: ["Orúkọ, Ìṣe, Àpejúwe","Orúkọ, Ìlú, Ìṣe","Àpèjúwe, Ìṣe, Àgọ","Orúkọ, Àpèjúwe, Ìmọ"], correct: 0 },
    { q: "'Ìjọba' ní ìtumọ̀ pé:", options: ["Government","School","Market","Farm"], correct: 0 },
    { q: "Òwe Yoruba pé: 'Ọmọ tí kò jẹ ìyá rẹ̀ ní...'", options: ["...ìjà ní ilé","...jẹ oúnjẹ ẹlòmíràn","...buru nínú ẹgbẹ́","...ní àánú"], correct: 0 },
    { q: "Bí a bá fẹ́ sọ 'Thank you' ní Yoruba, a ní:", options: ["Ẹ ṣéun","Ẹ káàbọ̀","Ẹ jọ̀ọ́","Ó dàárọ̀"], correct: 0 },
    { q: "Àwọn ìlú Yoruba pàtàkì jù lọ ni:", options: ["Ìbàdàn, Ẹ̀gbádò, Ìjẹ̀bú","Kano, Zaria, Sokoto","Enugu, Aba, Onitsha","Lagos, Abeokuta, Ogbomosho"], correct: 0 },
    { q: "Àkọlé ìwé tí Fagunwa kọ pàtàkì ni:", options: ["Ogboju Ode Ninu Igbo Irunmale","Ìjìnlẹ̀ Òye","Àṣà Àti Ìwà","Sọmọ Temi"], correct: 0 },
    { q: "Nínú Yoruba, ohun tó ń ṣàpèjúwe ohun tí ènìyàn ń ṣe ni:", options: ["Ìṣe","Orúkọ","Àpejúwe","Àfọkànsìn"], correct: 0 },
    { q: "'Ẹ káàárọ̀' ni ikini ìjí:", options: ["Òòrùn àárọ̀","Ọ̀sán","Ìrọlẹ́","Òru"], correct: 0 },
    { q: "'Omi' ní ìtumọ̀ pé:", options: ["Water","Fire","Earth","Air"], correct: 0 },
    { q: "Àpèjúwe ní ede Yoruba sọ pé:", options: ["Ó dára / Ó burú","Mo lọ / Mo wá","Tí / Àti","Bẹ́ẹ̀ ni / Bẹ́ẹ̀ kọ"], correct: 0 },
    { q: "Yoruba tonal language ni, ìyẹn túmọ̀ sí pé:", options: ["Ohun ìtumọ̀ ọ̀rọ̀ da lórí ohun àdúró","Gbogbo ọrọ̀ ní ohun kan","Ko sí ohun tíonka","Gbogbo ọ̀rọ̀ jọra"], correct: 0 },
    { q: "Kini ìtumọ̀ 'Ilé-iṣẹ́'?", options: ["Factory/Office","Home","School","Market"], correct: 0 },
    { q: "Ẹgbẹ̀rún ní:", options: ["1000","100","10000","500"], correct: 0 },
    { q: "Ìkìlọ̀ ní ewì Yoruba ń mú ìsọfúnni wá nípa:", options: ["Ìlera àti ìmọ̀","Orin àti ijó","Ogun àti ìjà","Ọjà àti owó"], correct: 0 },
    { q: "Kí ni 'Ẹni tó bá jà mọ ọmọ rẹ̀...' ń túmọ̀ sí?", options: ["Ọmọ tó jà mọ ẹbí rẹ̀ yóò ní àánú","Ọmọ tó jà mọ ẹbí rẹ̀ yóò jà","Ọmọ tó kùnà","Ọmọ tó ní ẹ̀tọ́"], correct: 0 },
    { q: "Orúkọ ìbílẹ̀ Yoruba mún ìmọ̀ wa nípa:", options: ["Ìgbà àti ipò ìbí","Ìtàn ẹran","Orin ijó","Ìṣẹ̀dálẹ̀ àkókò"], correct: 0 },
    { q: "'Olùkọ́' ní ìtumọ̀ pé:", options: ["Teacher","Doctor","Lawyer","Farmer"], correct: 0 },
  ],
  igbo: [
    { q: "Asụsụ Igbo bụ asụsụ ndị mmadụ nọ na:", options: ["Ndịda ọwụwa anyanwụ Naịjịrịa","Ọdịda anyanwụ Naịjịrịa","Ọrịa ọnụ Naịjịrịa","Ghana"], correct: 0 },
    { q: "'Ọ bụ onye ọ bụla bụ nwa nne ya' pụtara:", options: ["Everyone belongs to their mother","Only children matter","Family is wealth","Friends are family"], correct: 0 },
    { q: "Okwu 'ndewo' pụtara:", options: ["Hello/Greetings","Goodbye","Thank you","I am fine"], correct: 0 },
    { q: "Akwụkwọ ọgụgụ bụ:", options: ["A book for reading","A writing pad","A school bag","A pencil"], correct: 0 },
    { q: "Igbo pụtara 'ọ dị mma' bụ:", options: ["It is fine/OK","It is bad","I don't know","Go away"], correct: 0 },
    { q: "Ụmụ Igbo bụ ndị bi na:", options: ["Ala Igbo","Arewa","Yorubaland","Ibibioland"], correct: 0 },
    { q: "Nkà Igbo maka ime ihe dị mma a na-akpọ:", options: ["Ọrụ ụbọchị","Ọrụ mmụọ","Ọrụ ekwuru","Ọrụ ụgwọ"], correct: 0 },
    { q: "Onye ọrụ akwụkwọ bụ:", options: ["A teacher","A farmer","A trader","A soldier"], correct: 0 },
    { q: "Ihe 'ugwu' pụtara na asụsụ Igbo bụ:", options: ["Mountain/respect","River","Farm","House"], correct: 0 },
    { q: "Chi nke mmadụ pụtara:", options: ["Personal guardian spirit","A type of food","A festival","A musical instrument"], correct: 0 },
    { q: "Ọnụọgụ iri na abụọ bụ:", options: ["12","20","22","10"], correct: 0 },
    { q: "Olileanya pụtara:", options: ["Hope","Fear","Sadness","Anger"], correct: 0 },
    { q: "Asụsụ Igbo nwere ụdị olileanya maka:", options: ["Ọmụmụ ihe na mmekọrịta ọha","Ịzụ ahịa naanị","Egwu na egwuregwu","Agha na mba"], correct: 0 },
    { q: "'Onye wetara oji wetara ndụ' pụtara:", options: ["Kola nut is sacred and represents life","Kola nut is food","Kola nut is medicine","Kola nut is money"], correct: 0 },
    { q: "Nkọwa 'Ịgba Nkwụ' bụ:", options: ["Traditional marriage ceremony","Funeral rite","Harvest festival","New year celebration"], correct: 0 },
    { q: "Ihe nke 'ụlọ akwụkwọ' pụtara bụ:", options: ["School","Hospital","Market","Church"], correct: 0 },
    { q: "Ọmụmụ ọgụ pụtara:", options: ["Education","Warfare","Cooking","Farming"], correct: 0 },
    { q: "Mmadụ bụ ihe kasị mkpa na:", options: ["Ọgbakọ Igbo","Ahịa Ụzọ","Ọrụ Ala","Ọrụ Ozizi"], correct: 0 },
    { q: "Ụdị mkpọtụ asụsụ Igbo dị iche iche pụtara:", options: ["Different Igbo dialects exist across communities","Only one form of Igbo exists","All dialects are identical","Igbo has no dialects"], correct: 0 },
    { q: "'Ezigbo enyi' pụtara:", options: ["Good friend","Bad friend","New friend","Old enemy"], correct: 0 },
  ],
  hausa: [
    { q: "Harshen Hausa ana magana da shi a:", options: ["Arewacin Najeriya da Nijar","Kudancin Najeriya","Gabashin Afrika","Ghana"], correct: 0 },
    { q: "'Sannu' yana nufin:", options: ["Hello/Greetings","Goodbye","Thank you","Please"], correct: 0 },
    { q: "Kalmar 'gida' na nufin:", options: ["House/Home","Market","School","Farm"], correct: 0 },
    { q: "Wane ne ya kafa Daular Sokoto?", options: ["Usman ɗan Fodiyo","Sarki Muhammadu","Attahiru I","Yunfa"], correct: 0 },
    { q: "'Nã gõde' yana nufin:", options: ["Thank you","Good morning","How are you","Goodbye"], correct: 0 },
    { q: "Adabin Hausa ya haɗa da:", options: ["Waƙe, tatsuniya da karin magana","Wasan kwaikwayo kawai","Wasiƙa kawai","Adana bayanan tarihi"], correct: 0 },
    { q: "Karin magana yana aiki a matsayin:", options: ["Hikimar magana ta gargajiya","Waƙa ta zamani","Harshen yara","Littafin karatu"], correct: 0 },
    { q: "Babban birnin Jihar Kano shi ne:", options: ["Kano","Kaduna","Sokoto","Zaria"], correct: 0 },
    { q: "'Makaranta' tana nufin:", options: ["School","Hospital","Market","Church"], correct: 0 },
    { q: "Girman lissafi a Hausa: 'Ɗari' yana nufin:", options: ["100","10","1000","50"], correct: 0 },
    { q: "Tatsuniyar Hausa galibi tana koyarwa ta:", options: ["Ɗabi'a da hikima","Yaƙi","Kasuwanci","Wasanni"], correct: 0 },
    { q: "Harshen Hausa yana da haruffa nawa a cikin sauƙaƙan rubutun Latin?", options: ["26 + na musamman","20","30","15"], correct: 0 },
    { q: "'Ruwa' yana nufin:", options: ["Water","Fire","Earth","Air"], correct: 0 },
    { q: "Musulunci ya shigo Hausaland kusan a:", options: ["Karni na 14","Karni na 10","Karni na 20","Karni na 5"], correct: 0 },
    { q: "'Ina lafiya' yana nufin:", options: ["I am fine/in good health","I am hungry","I am going","I am tired"], correct: 0 },
    { q: "Masarautar Kano an kafa ta ne a:", options: ["Kusan karni na 10","Karni na 20","Karni na 5","Karni na 15"], correct: 0 },
    { q: "Waƙar baka a al'adar Hausa tana da muhimmanci domin:", options: ["Adana tarihi da yada al'adu","Koyo lissafi","Yin kasuwanci","Koyon aikin gona"], correct: 0 },
    { q: "'Yaro' yana nufin:", options: ["Boy/young person","Girl","Old man","Teacher"], correct: 0 },
    { q: "Bambancin rubutun Hausa da harshen Larabci shi ne:", options: ["Hausa yana amfani da haruffa na Latin","Duka daya ne","Larabci ya fi Hausa rikitarwa","Hausa ba shi da rubutu"], correct: 0 },
    { q: "'Malam' yana nufin:", options: ["Teacher/educated person","Doctor","Farmer","Trader"], correct: 0 },
  ],
  basictech: [
    { q: "A lever is a simple machine that:", options: ["Amplifies force using a fulcrum","Generates electricity","Pumps water","Converts heat to motion"], correct: 0 },
    { q: "The unit of electrical current is:", options: ["Ampere","Volt","Ohm","Watt"], correct: 0 },
    { q: "Which tool is used to measure diameter of a round object precisely?", options: ["Vernier callipers","Ruler","Set square","Protractor"], correct: 0 },
    { q: "A pulley is used to:", options: ["Change direction of force and lift loads","Generate electricity","Cut materials","Mix substances"], correct: 0 },
    { q: "Wood is joined using a:", options: ["Nail, screw or adhesive","Weld","Solder","Bolt only"], correct: 0 },
    { q: "Soldering is a technique used in:", options: ["Joining electronic components","Cutting metals","Painting surfaces","Measuring dimensions"], correct: 0 },
    { q: "The correct PPE for metal work includes:", options: ["Safety goggles and gloves","Only goggles","Only gloves","No PPE needed"], correct: 0 },
    { q: "A resistor in an electrical circuit:", options: ["Controls the flow of current","Stores charge","Generates current","Switches current on/off"], correct: 0 },
    { q: "Which is a renewable energy source?", options: ["Solar energy","Coal","Petrol","Natural gas"], correct: 0 },
    { q: "A hacksaw is used for:", options: ["Cutting metal","Hammering nails","Drilling holes","Measuring length"], correct: 0 },
    { q: "The gear system is used to:", options: ["Change speed and torque","Only slow down machines","Generate electricity","Pump water"], correct: 0 },
    { q: "An electric circuit must be ___ for current to flow:", options: ["Complete/closed","Open","Broken","Earthed only"], correct: 0 },
    { q: "A filing process in metalwork:", options: ["Smooths and shapes metal surfaces","Cuts metal in half","Welds metal","Bends metal"], correct: 0 },
    { q: "Density is calculated as:", options: ["Mass ÷ Volume","Volume ÷ Mass","Mass × Volume","Mass + Volume"], correct: 0 },
    { q: "Which metal does not rust?", options: ["Stainless steel","Iron","Carbon steel","Mild steel"], correct: 0 },
    { q: "A screw converts:", options: ["Rotary motion into linear motion","Linear to electrical","Heat to motion","Force to electricity"], correct: 0 },
    { q: "The function of a fuse in a circuit is to:", options: ["Protect against overcurrent","Increase current","Store electricity","Generate voltage"], correct: 0 },
    { q: "Hand tools require ___ to operate:", options: ["Human muscle power","Electricity","Fuel","Batteries"], correct: 0 },
    { q: "An inclined plane is used to:", options: ["Move heavy objects with less effort","Generate electricity","Cut materials","Measure angles"], correct: 0 },
    { q: "Welding joins metals by:", options: ["Melting and fusing them together","Gluing","Screwing","Nailing"], correct: 0 },
  ],
  literature: [
    { q: "A novel is a type of:", options: ["Long prose fiction","Short poem","Play script","Magazine article"], correct: 0 },
    { q: "'Things Fall Apart' was written by:", options: ["Chinua Achebe","Wole Soyinka","Ngugi wa Thiong'o","J.P. Clark"], correct: 0 },
    { q: "Dramatic irony occurs when:", options: ["The audience knows something the characters do not","The character knows more than the audience","The plot is very simple","Dialogue is poetic"], correct: 0 },
    { q: "A soliloquy is:", options: ["A speech spoken alone on stage to reveal inner thoughts","A conversation between two characters","A stage direction","A poem in a play"], correct: 0 },
    { q: "Which literary device uses exaggeration for effect?", options: ["Hyperbole","Simile","Metaphor","Alliteration"], correct: 0 },
    { q: "The protagonist is:", options: ["The main character","The villain","The narrator","A minor character"], correct: 0 },
    { q: "Alliteration is the repetition of:", options: ["Initial consonant sounds in close succession","End rhyme","A whole line","A central idea"], correct: 0 },
    { q: "The setting of a story refers to:", options: ["The time and place of events","The main conflict","The author's purpose","The plot twist"], correct: 0 },
    { q: "A tragedy ends with:", options: ["Death or disaster for the main character","A happy resolution","Reconciliation","Comedy"], correct: 0 },
    { q: "'A Man of the People' was written by:", options: ["Chinua Achebe","Wole Soyinka","Ben Okri","Cyprian Ekwensi"], correct: 0 },
    { q: "Onomatopoeia is:", options: ["Words that sound like what they describe (e.g. bang, hiss)","Repetition of ideas","A type of rhyme","End stopping"], correct: 0 },
    { q: "The theme of a literary work is:", options: ["The central message or idea","The plot summary","The characters involved","The setting"], correct: 0 },
    { q: "Foreshadowing is a technique used to:", options: ["Hint at future events in a story","Describe the setting","Develop a character","End a poem"], correct: 0 },
    { q: "A couplet in poetry is:", options: ["Two rhyming lines","Four lines","A stanza of six lines","A single line"], correct: 0 },
    { q: "'Death and the King's Horseman' was written by:", options: ["Wole Soyinka","Chinua Achebe","J.P. Clark","Elechi Amadi"], correct: 0 },
    { q: "Point of view in fiction refers to:", options: ["The perspective from which a story is narrated","The author's biography","The setting details","The climax of the plot"], correct: 0 },
    { q: "A flashback is:", options: ["A scene set earlier in time than the current narrative","A type of ending","A form of dialogue","A character description"], correct: 0 },
    { q: "Prose writing is different from poetry because it:", options: ["Follows natural speech rhythms without verse structure","Always rhymes","Has no characters","Is always shorter"], correct: 0 },
    { q: "The climax of a story is:", options: ["The point of highest tension or turning point","The introduction","The falling action","The resolution"], correct: 0 },
    { q: "Symbolism in literature means:", options: ["Objects or actions represent deeper meanings","Exact descriptions","Repetition of lines","Use of real names"], correct: 0 },
  ],
};

// Merge extra data into EXAM_DATA
Object.assign(EXAM_DATA, EXTRA_EXAM_DATA);

// Fill any still-missing subjects with placeholder data
SUBJECTS.forEach(s => {
  if (!EXAM_DATA[s.key]) {
    EXAM_DATA[s.key] = Array.from({length: 20}, (_, i) => ({
      q: `${s.name} question ${i + 1}: Sample question for practice`, options: ["Option A (correct)","Option B","Option C","Option D"], correct: 0
    }));
  }
});

// ================================================
// FLASHCARD DATA
// ================================================
const FLASHCARD_DATA = {
  math: [
    { q: "What is the formula for the area of a circle?", a: "A = πr²" },
    { q: "What is the Pythagoras theorem?", a: "a² + b² = c²" },
    { q: "Differentiate y = xⁿ", a: "dy/dx = nxⁿ⁻¹" },
    { q: "What is the sum of angles in a triangle?", a: "180°" },
    { q: "How do you calculate gradient?", a: "Rise / Run = (y₂−y₁) / (x₂−x₁)" },
    { q: "What is the quadratic formula?", a: "x = (−b ± √(b²−4ac)) / 2a" },
    { q: "Volume of a sphere?", a: "V = (4/3)πr³" },
    { q: "What is π (pi) approximately?", a: "3.14159 or 22/7" },
  ],
  chemistry: [
    { q: "What is the chemical symbol for Gold?", a: "Au (from Latin Aurum)" },
    { q: "What is the formula for sulphuric acid?", a: "H₂SO₄" },
    { q: "State the law of conservation of mass", a: "Mass is neither created nor destroyed in a chemical reaction" },
    { q: "What is an exothermic reaction?", a: "A reaction that releases heat energy to the surroundings" },
    { q: "Define a mole", a: "6.02 × 10²³ particles of a substance (Avogadro's number)" },
    { q: "What are isotopes?", a: "Atoms of the same element with different numbers of neutrons" },
  ],
  physics: [
    { q: "State Newton's First Law", a: "An object remains at rest or uniform motion unless acted upon by an external force" },
    { q: "What is the formula for power?", a: "P = Work / Time = IV" },
    { q: "Define wave frequency", a: "Number of complete oscillations per second (measured in Hz)" },
    { q: "What is Ohm's Law?", a: "V = IR (Voltage = Current × Resistance)" },
    { q: "What is absolute zero?", a: "−273.15°C or 0 Kelvin — the lowest possible temperature" },
    { q: "Formula for gravitational potential energy?", a: "PE = mgh" },
  ],
  biology: [
    { q: "What is the full form of DNA?", a: "Deoxyribonucleic Acid" },
    { q: "Where does photosynthesis take place?", a: "In the chloroplasts of plant cells" },
    { q: "What is osmosis?", a: "Movement of water from high to low concentration across a semi-permeable membrane" },
    { q: "Name the four blood groups", a: "A, B, AB, O" },
    { q: "What is the function of red blood cells?", a: "To carry oxygen using haemoglobin" },
    { q: "What organelle is the powerhouse of the cell?", a: "Mitochondria" },
  ],
  economics: [
    { q: "Define opportunity cost", a: "The value of the next best alternative forgone when making a choice" },
    { q: "What is elastic demand?", a: "When a change in price causes a more than proportionate change in quantity demanded (PED > 1)" },
    { q: "What is GDP?", a: "Gross Domestic Product — total value of goods and services produced in a country in a year" },
    { q: "Define inflation", a: "A sustained general rise in the price level of goods and services" },
    { q: "What are the factors of production?", a: "Land, Labour, Capital, Entrepreneurship" },
    { q: "What is a monopoly?", a: "A market structure where only one seller controls the entire supply" },
  ],
};

// ================================================
// COURSE CONTENT
// ================================================
const COURSE_CONTENT = {
  math: `<h2>📐 Mathematics — Study Guide</h2>
<h3>Algebra</h3>
<p>Algebra deals with mathematical symbols and rules for manipulating those symbols. Key topics include solving linear equations, quadratic equations, inequalities, and understanding functions.</p>
<p><strong>Linear Equation:</strong> ax + b = 0, solve by isolating x: x = −b/a</p>
<p><strong>Quadratic Formula:</strong> x = (−b ± √(b²−4ac)) / 2a</p>
<h3>Geometry</h3>
<p>Geometry covers shapes, sizes, and properties of figures. Key formulas:</p>
<ul><li>Area of circle: πr²</li><li>Circumference: 2πr</li><li>Area of triangle: ½ × base × height</li><li>Pythagoras: a² + b² = c²</li></ul>
<h3>Statistics</h3>
<p>Statistics involves collecting, analysing, and interpreting data. Learn mean, median, mode, and standard deviation.</p>
<p><strong>Mean</strong> = Sum of values ÷ Number of values</p>
<p><strong>Median</strong> = Middle value when sorted. <strong>Mode</strong> = Most frequent value.</p>
<h3>Calculus (Further/University)</h3>
<p>Differentiation: rate of change. Integration: area under curve. For y = xⁿ, dy/dx = nxⁿ⁻¹.</p>`,
  chemistry: `<h2>🧪 Chemistry — Study Guide</h2>
<h3>Atomic Structure</h3>
<p>An atom consists of protons and neutrons in the nucleus, with electrons orbiting in shells. Atomic number = number of protons. Mass number = protons + neutrons.</p>
<h3>Bonding</h3>
<p><strong>Ionic bonding:</strong> Transfer of electrons (metal + non-metal). <strong>Covalent bonding:</strong> Sharing of electrons (non-metal + non-metal).</p>
<h3>Acids and Bases</h3>
<p>Acids have pH < 7, bases have pH > 7, neutral = 7. Acid + Base → Salt + Water (neutralisation). Strong acids: HCl, H₂SO₄, HNO₃.</p>
<h3>Organic Chemistry</h3>
<p>Carbon compounds. Alkanes (single bonds, CₙH₂ₙ₊₂), Alkenes (double bonds, CₙH₂ₙ), Alkynes (triple bonds). Functional groups define properties.</p>
<h3>Electrolysis</h3>
<p>Decomposition of a compound by electricity. Cations move to cathode (reduction), anions move to anode (oxidation).</p>`,
  physics: `<h2>⚛️ Physics — Study Guide</h2>
<h3>Mechanics</h3>
<p>Newton's Laws: (1) Inertia, (2) F=ma, (3) Action-reaction. Equations of motion: v=u+at, s=ut+½at², v²=u²+2as.</p>
<h3>Waves</h3>
<p>Wave speed = frequency × wavelength (v = fλ). Electromagnetic waves need no medium. Sound waves need a medium. Transverse waves: displacement perpendicular to direction.</p>
<h3>Electricity</h3>
<p>Ohm's Law: V = IR. Power: P = IV = I²R = V²/R. Resistors in series: R = R₁+R₂. In parallel: 1/R = 1/R₁ + 1/R₂.</p>
<h3>Thermodynamics</h3>
<p>Heat transfer: conduction, convection, radiation. Specific heat capacity: Q = mcΔT.</p>
<h3>Modern Physics</h3>
<p>Radioactivity: alpha (α), beta (β), gamma (γ). Half-life is time for half of atoms to decay. E=mc² — Einstein's mass-energy relation.</p>`,
  biology: `<h2>🧬 Biology — Study Guide</h2>
<h3>Cell Biology</h3>
<p>The cell is the basic unit of life. Prokaryotic cells (bacteria) lack a membrane-bound nucleus. Eukaryotic cells (animals, plants, fungi) have a nucleus. Organelles: mitochondria (energy), ribosomes (protein synthesis), nucleus (genetic info).</p>
<h3>Genetics</h3>
<p>DNA carries genetic information. Genes are segments of DNA. Chromosomes: humans have 46 (23 pairs). Mendel's laws: Law of segregation, Law of independent assortment.</p>
<h3>Ecology</h3>
<p>Ecology studies relationships between organisms and their environment. Food chain: Producer → Primary consumer → Secondary consumer → Tertiary consumer. Nutrient cycles: carbon, nitrogen, water.</p>
<h3>Human Physiology</h3>
<p>Digestive system breaks food into nutrients. Circulatory system transports blood. Respiratory system exchanges gases. Excretory system removes waste.</p>`,
  economics: `<h2>📊 Economics — Study Guide</h2>
<h3>Basic Concepts</h3>
<p>Economics studies how scarce resources are allocated. Microeconomics = individual units. Macroeconomics = whole economy. Opportunity cost = best alternative forgone.</p>
<h3>Demand and Supply</h3>
<p>Law of Demand: price rises → demand falls (inverse). Law of Supply: price rises → supply rises (direct). Equilibrium: where demand = supply.</p>
<h3>Market Structures</h3>
<p>Perfect competition: many sellers, identical products. Monopoly: one seller. Oligopoly: few sellers. Monopolistic competition: many sellers, differentiated products.</p>
<h3>National Income</h3>
<p>GDP = total output. GNP = GDP + net income from abroad. GNP per capita = GNP ÷ population. Circular flow of income: households → firms → government.</p>
<h3>Fiscal & Monetary Policy</h3>
<p>Fiscal policy: government spending and taxation. Monetary policy: central bank controlling money supply and interest rates.</p>`,

  government: `<h2>🏛️ Government — Study Guide</h2>
<h3>Forms of Government</h3>
<p>Democracy: rule by the people. Federalism: power shared between central and state governments. Unitary: all power at the centre. Confederation: states hold most power.</p>
<h3>Nigerian Constitution</h3>
<p>Nigeria operates under the 1999 Constitution (as amended). It establishes three arms of government: Executive (President), Legislature (National Assembly), and Judiciary (Courts). The principle of separation of powers ensures no arm dominates.</p>
<h3>Electoral System</h3>
<p>INEC manages elections in Nigeria. Voters must be 18+ and registered. Types of elections: Presidential, Governorship, National Assembly, State House of Assembly, and Local Government elections.</p>
<h3>International Organisations</h3>
<p>UN (United Nations) — global peace and security. ECOWAS — West African economic integration. AU (African Union) — African solidarity. Commonwealth — links former British colonies.</p>
<h3>Human Rights</h3>
<p>Rights guaranteed by the Nigerian constitution include: right to life, education, fair hearing, freedom of expression, and freedom of movement.</p>`,

  geography: `<h2>🌍 Geography — Study Guide</h2>
<h3>Physical Geography</h3>
<p>The Earth has four major spheres: lithosphere (rocks/land), hydrosphere (water), atmosphere (air), and biosphere (living things). Plate tectonics causes earthquakes and volcanoes at plate boundaries.</p>
<h3>Climate and Weather</h3>
<p>Climate is long-term weather patterns. Nigeria has tropical climate: high temperatures, two seasons (rainy and dry). North is drier (semi-arid/Sahel); south is wetter (tropical rainforest).</p>
<h3>Population</h3>
<p>Nigeria has ~220 million people — Africa's most populous country. Factors affecting population: birth rate, death rate, migration. Urbanisation is rapid due to rural-urban migration.</p>
<h3>Map Reading</h3>
<p>Latitude (horizontal lines) measures north-south position. Longitude (vertical lines) measures east-west. The equator is 0° latitude. Prime Meridian (Greenwich) is 0° longitude. Scale = map distance ÷ actual distance.</p>
<h3>Economic Geography</h3>
<p>Nigeria's economy depends on oil (Niger Delta), agriculture (cassava, cocoa, groundnut), and services. Key resources: crude oil, coal, limestone, tin.</p>`,

  accounting: `<h2>🧾 Accounting — Study Guide</h2>
<h3>Basic Principles</h3>
<p>The accounting equation: Assets = Liabilities + Capital. Double-entry bookkeeping: every transaction has equal debit and credit entries. Assets are debited when they increase; liabilities and capital are credited when they increase.</p>
<h3>Books of Account</h3>
<p>Books of original entry: sales day book, purchases day book, returns books, cash book, journal. The ledger (general, debtors', creditors') is where accounts are classified and summarised.</p>
<h3>Final Accounts</h3>
<p>Trading Account: shows gross profit (Sales − Cost of Goods Sold). Profit & Loss Account: shows net profit (Gross Profit − Expenses). Balance Sheet: lists assets, liabilities, and capital at a specific date.</p>
<h3>Depreciation</h3>
<p>Straight-line method: Cost − Scrap Value ÷ Useful Life. Reducing balance method: fixed % applied to net book value each year.</p>
<h3>Bank Reconciliation</h3>
<p>Reconciles the cash book with the bank statement by accounting for unpresented cheques, uncredited deposits, bank charges, and standing orders.</p>`,

  commerce: `<h2>🛒 Commerce — Study Guide</h2>
<h3>Trade</h3>
<p>Home trade (within the country): wholesale (manufacturer to retailer) and retail (shop to consumer). Foreign trade: import (goods brought in), export (goods sent out), entrepôt (re-export).</p>
<h3>Aids to Trade</h3>
<p>Banking, insurance, transport, communication, advertising, and warehousing all support trade. They make trade easier, faster, and safer.</p>
<h3>Business Organisations</h3>
<p>Sole proprietorship: one owner. Partnership: 2–20 members. Limited liability company: shareholders with limited liability. Cooperative: owned by members equally. Public corporation: government-owned.</p>
<h3>Banking</h3>
<p>Commercial banks offer savings, current accounts, loans, and transfers. Central bank regulates money supply and commercial banks. CBN is Nigeria's central bank.</p>
<h3>Insurance</h3>
<p>Key principles: insurable interest, utmost good faith, indemnity, subrogation, contribution. Types: life, motor, fire, marine, accident.</p>`,

  civic: `<h2>🤝 Civic Education — Study Guide</h2>
<h3>Citizenship</h3>
<p>Citizens have rights (education, health, expression, movement) and responsibilities (paying taxes, obeying laws, voting, service). Citizenship is obtained by birth, descent, registration, or naturalisation.</p>
<h3>Democracy</h3>
<p>Features of democracy: free and fair elections, rule of law, separation of powers, freedom of speech, independent judiciary. Nigeria is a Federal Republic with a presidential system.</p>
<h3>Human Rights</h3>
<p>The Universal Declaration of Human Rights (1948) protects everyone regardless of race, gender, or nationality. Nigerian constitution protects fundamental rights under Chapter 4.</p>
<h3>Anti-Corruption</h3>
<p>Corruption undermines development. Key anti-corruption agencies: EFCC (Economic and Financial Crimes Commission), ICPC (Independent Corrupt Practices Commission), NAFDAC.</p>
<h3>National Values</h3>
<p>Nigeria's core values: unity, faith, peace, progress. The national pledge and anthem reinforce shared identity and commitment to the nation.</p>`,

  further: `<h2>🔢 Further Mathematics — Study Guide</h2>
<h3>Complex Numbers</h3>
<p>A complex number is z = a + bi where a is real part and b is imaginary part. Modulus |z| = √(a² + b²). Conjugate of a + bi is a − bi. Operations follow normal algebra with i² = −1.</p>
<h3>Matrices</h3>
<p>A matrix is a rectangular array of numbers. Addition: element by element. Multiplication: rows × columns. Determinant of 2×2 matrix [[a,b],[c,d]] = ad − bc. Identity matrix has 1s on diagonal.</p>
<h3>Calculus</h3>
<p>Differentiation: d/dx(xⁿ) = nxⁿ⁻¹. Product rule: d(uv)/dx = u(dv/dx) + v(du/dx). Integration is the reverse: ∫xⁿdx = xⁿ⁺¹/(n+1) + C. Definite integration finds area under curves.</p>
<h3>Statistics & Probability</h3>
<p>Permutations: arrangements (order matters). Combinations: selections (order doesn't matter). Addition rule: P(A ∪ B) = P(A) + P(B) − P(A ∩ B). Binomial expansion: (a+b)ⁿ uses Pascal's triangle or nCr.</p>
<h3>Sequences & Series</h3>
<p>AP: a, a+d, a+2d... Sum = n/2(2a + (n−1)d). GP: a, ar, ar²... Sum = a(rⁿ − 1)/(r − 1). Convergent GP sum to infinity = a/(1−r) when |r| < 1.</p>`,

  agric: `<h2>🌾 Agricultural Science — Study Guide</h2>
<h3>Crop Production</h3>
<p>Steps: land preparation (clearing, tilling), planting (seeds, seedlings, cuttings), cultural practices (weeding, fertilising, irrigation), harvesting, storage. Major crops: cassava, maize, yam, sorghum, cocoa, groundnut.</p>
<h3>Soil Science</h3>
<p>Soil composition: minerals, humus, water, air, organisms. Types: sandy (poor water retention), clay (waterlogged), loamy (ideal). Soil pH affects nutrient availability. Acidic soil needs liming.</p>
<h3>Animal Husbandry</h3>
<p>Livestock: cattle, sheep, goats, pigs, poultry. Management includes feeding, housing, disease control, breeding. Vaccines prevent viral diseases. Antibiotics treat bacterial infections.</p>
<h3>Farm Inputs</h3>
<p>Fertilisers: organic (compost, manure) and inorganic (NPK). Pesticides: insecticides, herbicides, fungicides. Irrigation: drip, overhead sprinkler, furrow systems.</p>
<h3>Agri-Business</h3>
<p>Commercial farming for profit. Value chain: production → processing → marketing. Agro-processing adds value (e.g. cassava → garri). Cooperatives help small farmers access markets and credit.</p>`,

  cs: `<h2>💻 Computer Science — Study Guide</h2>
<h3>Hardware & Software</h3>
<p>Hardware: physical components (CPU, RAM, hard disk, monitor, keyboard). Software: programs and operating systems. System software (OS): Windows, Linux. Application software: Word, Excel, browsers.</p>
<h3>Number Systems</h3>
<p>Binary (base 2): 0 and 1. Decimal (base 10): 0–9. Hexadecimal (base 16): 0–9 and A–F. Convert 10 to binary: 1010. 1 byte = 8 bits. 1 KB = 1024 bytes. 1 MB = 1024 KB.</p>
<h3>Programming Concepts</h3>
<p>Algorithm: step-by-step problem solution. Flowchart: visual algorithm. Variables store data. Loops repeat actions. Conditionals (if/else) make decisions. Languages: Python, Java, C++, JavaScript.</p>
<h3>Networking</h3>
<p>LAN (Local Area Network): within a building. WAN (Wide Area Network): covers large distances. Internet uses TCP/IP protocol. IP address identifies devices. Router connects networks. Firewall provides security.</p>
<h3>Cybersecurity</h3>
<p>Threats: viruses, malware, phishing, ransomware. Protection: antivirus, strong passwords, 2FA, regular updates, encryption. Never click suspicious links or share passwords.</p>`,

  crs: `<h2>✝️ Christian Religious Studies — Study Guide</h2>
<h3>Old Testament</h3>
<p>The Pentateuch (first five books): Genesis, Exodus, Leviticus, Numbers, Deuteronomy. Key figures: Abraham (father of faith), Moses (law giver), David (king and psalmist), Solomon (wisdom). The Ten Commandments were given at Mount Sinai.</p>
<h3>New Testament</h3>
<p>Jesus Christ: born in Bethlehem, baptised by John, chose 12 disciples, performed miracles, crucified and resurrected. The Sermon on the Mount (Matthew 5–7) contains the Beatitudes. Paul wrote most epistles.</p>
<h3>Church History</h3>
<p>Early Church grew after Pentecost (Acts 2). Paul's missionary journeys spread Christianity. The early church faced persecution under Rome. Christianity came to West Africa through missionaries in the 19th century.</p>
<h3>Christian Values</h3>
<p>Love, forgiveness, humility, service. The Greatest Commandment (Matthew 22): Love God and love your neighbour. Fruits of the Spirit (Galatians 5): love, joy, peace, patience, kindness, goodness, faithfulness, gentleness, self-control.</p>
<h3>Key Themes</h3>
<p>Salvation through faith in Jesus. Prayer: Lord's Prayer as a model. Stewardship: responsible use of God's gifts. Justice and righteousness in society.</p>`,

  history: `<h2>🏺 History — Study Guide</h2>
<h3>Pre-Colonial Nigeria</h3>
<p>Major pre-colonial states: Benin Kingdom, Oyo Empire, Sokoto Caliphate, Kanem-Bornu, Igbo political systems. Societies had trade, governance, and culture before colonialism.</p>
<h3>Colonial Period</h3>
<p>The Berlin Conference (1884–85) partitioned Africa. Britain colonised Nigeria — amalgamated north and south in 1914 under Lord Lugard. Indirect rule used local rulers. Nigeria gained independence on October 1, 1960.</p>
<h3>Post-Independence Nigeria</h3>
<p>First Republic (1960–66): Tafawa Balewa as PM. Military coups followed. Civil War (1967–70). Return to democracy: 1979 (2nd Republic), 1999 (4th Republic). Current constitution: 1999.</p>
<h3>African History</h3>
<p>Trans-Atlantic slave trade lasted ~400 years. Abolition: British parliament 1807. African independence movements: Ghana (1957 first), Nigeria (1960). OAU (1963) became African Union (2002). Apartheid ended in South Africa 1994.</p>
<h3>World History</h3>
<p>World War I (1914–18): European powers. World War II (1939–45): Allied vs Axis. UN formed 1945. Cold War: USA vs USSR. Decolonisation in Africa and Asia 1950s–1970s.</p>`,

  french: `<h2>🇫🇷 French — Study Guide</h2>
<h3>Greetings & Basic Phrases</h3>
<p>Bonjour (Good morning/day), Bonsoir (Good evening), Au revoir (Goodbye), Merci (Thank you), S'il vous plaît (Please), Excusez-moi (Excuse me). Comment allez-vous? (How are you? formal). Ça va? (How are you? informal).</p>
<h3>Articles & Nouns</h3>
<p>Definite articles: le (masc), la (fem), les (plural). Indefinite: un (masc), une (fem), des (plural). Nouns have gender — learn with the article. Plural: usually add -s. E.g. le livre → les livres.</p>
<h3>Verbs</h3>
<p>Être (to be): je suis, tu es, il/elle est, nous sommes, vous êtes, ils sont. Avoir (to have): j'ai, tu as, il a, nous avons, vous avez, ils ont. Regular -er verbs: parler → je parle, tu parles, il parle.</p>
<h3>Numbers & Time</h3>
<p>1–10: un, deux, trois, quatre, cinq, six, sept, huit, neuf, dix. 20 = vingt, 30 = trente, 70 = soixante-dix, 80 = quatre-vingts, 90 = quatre-vingt-dix. Quelle heure est-il? (What time is it?)</p>
<h3>Vocabulary Themes</h3>
<p>Family: la famille, le père, la mère, le frère, la sœur. Food: le pain (bread), l'eau (water), le repas (meal). School: l'école, le professeur, les élèves, le cahier.</p>`,

  marketing: `<h2>📣 Marketing — Study Guide</h2>
<h3>Marketing Concepts</h3>
<p>Marketing identifies and satisfies customer needs profitably. The 4Ps: Product (design, branding), Price (skimming, penetration, competitive), Place (distribution channels), Promotion (advertising, sales promotions, PR, personal selling).</p>
<h3>Market Research</h3>
<p>Primary research: surveys, interviews, observations (firsthand data). Secondary research: using existing data (reports, statistics). Market segmentation divides consumers by demographics, geography, psychographics, or behaviour.</p>
<h3>Product Life Cycle</h3>
<p>Introduction → Growth → Maturity → Decline. Strategies differ at each stage. Extension strategies (new markets, improvements) can prolong maturity. Loss leaders attract customers to buy other products.</p>
<h3>Branding & Promotion</h3>
<p>A brand creates identity and loyalty. Advertising through TV, radio, social media, billboards. Sales promotion: discounts, coupons, buy-one-get-one. PR builds public image. E-marketing uses digital platforms.</p>
<h3>Consumer Behaviour</h3>
<p>Factors affecting buying decisions: price, quality, social influence, advertising, income. CRM (Customer Relationship Management) retains loyal customers. SWOT analysis assesses strengths, weaknesses, opportunities, threats.</p>`,

  entrepren: `<h2>💡 Entrepreneurship — Study Guide</h2>
<h3>Entrepreneurship Basics</h3>
<p>An entrepreneur identifies opportunities, organises resources, takes risks, and creates value. Key qualities: creativity, resilience, leadership, problem-solving. SMEs (Small and Medium Enterprises) drive economic growth and employment.</p>
<h3>Business Planning</h3>
<p>A business plan includes: executive summary, business description, market analysis, operational plan, financial projections. It guides the business and attracts investors or loans.</p>
<h3>Sources of Finance</h3>
<p>Personal savings, bank loans, microfinance, angel investors, venture capital, grants. Working capital = current assets − current liabilities. Cash flow management prevents insolvency.</p>
<h3>Business Structures</h3>
<p>Sole proprietorship (one owner, unlimited liability). Partnership (2–20 members). Limited liability company (shareholders protected). Cooperative (members-owned). Each has pros and cons for tax, liability, and control.</p>
<h3>Business Growth</h3>
<p>Break-even: where total revenue = total cost. Strategies for growth: diversification, market penetration, product development, franchising. Networking, branding, and digital marketing drive modern business success.</p>`,

  health: `<h2>🏥 Health Education — Study Guide</h2>
<h3>Personal Health</h3>
<p>Good health requires: balanced nutrition, regular exercise, sufficient sleep, personal hygiene, and regular medical check-ups. Personal hygiene: daily bathing, hand washing, dental care, clean clothing.</p>
<h3>Nutrition</h3>
<p>Six classes of food: carbohydrates (energy), proteins (growth/repair), fats (energy reserve), vitamins (regulate body functions), minerals (bones/blood), water (transport/cooling). A balanced diet contains all classes in right proportions.</p>
<h3>Disease Prevention</h3>
<p>Communicable diseases spread through bacteria, viruses, parasites. Prevention: vaccines, hand washing, safe water, mosquito nets, safe sex. Non-communicable: diabetes, hypertension, cancer — linked to lifestyle.</p>
<h3>Reproductive Health</h3>
<p>Puberty brings physical and emotional changes. STIs (sexually transmitted infections) are prevented by abstinence, condoms, and partner faithfulness. HIV/AIDS has no cure but can be managed with antiretroviral drugs (ARVs).</p>
<h3>First Aid</h3>
<p>DRSABC: Danger, Response, Send for help, Airway, Breathing, Circulation. Burns: cool with running water. Choking: back blows + abdominal thrusts. Bleeding: apply pressure. Always call emergency services (122 or 112 in Nigeria).</p>`,

  homeeco: `<h2>🏠 Home Economics — Study Guide</h2>
<h3>Food & Nutrition</h3>
<p>Nutrients: proteins (meat, fish, eggs), carbohydrates (rice, bread, yam), fats (oils, butter), vitamins (fruits, vegetables), minerals (calcium, iron, iodine), water. Deficiency diseases: kwashiorkor (protein), scurvy (Vitamin C), rickets (Vitamin D), anaemia (iron).</p>
<h3>Food Preparation</h3>
<p>Cooking methods: boiling, frying, steaming, baking, roasting, grilling. Food safety: store perishables in the fridge, cook meat thoroughly, wash hands before cooking, prevent cross-contamination between raw and cooked foods.</p>
<h3>Clothing & Textile</h3>
<p>Natural fibres: cotton, wool, silk, linen. Synthetic fibres: nylon, polyester, acrylic. Laundry: wash, dry, iron, and store correctly. Care labels on clothes give washing instructions. Sewing skills: hand stitches, machine sewing, pattern cutting.</p>
<h3>Family Life</h3>
<p>The family is the basic unit of society. Types: nuclear, extended, single-parent. Family roles: provision, nurturing, socialisation. Child development stages: infancy, early childhood, middle childhood, adolescence. Breastfeeding recommended for 6 months exclusively.</p>
<h3>Consumer Education</h3>
<p>Make informed choices: compare prices and quality, read labels, understand rights. Budget: plan income and expenditure. Avoid impulse buying. Consumer protection: NAFDAC, SON (Standards Organisation of Nigeria) safeguard buyers.</p>`,

  music: `<h2>🎵 Music — Study Guide</h2>
<h3>Music Theory</h3>
<p>Staff: five horizontal lines where notes are written. Clefs: treble (G clef) for higher pitch, bass (F clef) for lower. Notes: semibreve (4 beats), minim (2 beats), crotchet (1 beat), quaver (½ beat). Time signatures: 4/4 (common time), 3/4 (waltz).</p>
<h3>Scales & Intervals</h3>
<p>Musical alphabet: A B C D E F G. Major scale: W W H W W W H (whole and half steps). Chromatic scale: 12 semitones. Intervals: unison, 2nd, 3rd, 4th, 5th (perfect), 6th, 7th, octave.</p>
<h3>Dynamics & Tempo</h3>
<p>Dynamics: pp (very soft), p (soft/piano), mp (medium soft), mf (medium loud), f (forte/loud), ff (very loud). Tempo: Largo (very slow), Adagio (slow), Andante (walking pace), Allegro (fast), Presto (very fast).</p>
<h3>African Music</h3>
<p>Nigerian music traditions: Jùjú (Yoruba, King Sunny Ade), Highlife (West Africa), Afrobeats (contemporary, Fela Kuti's Afrobeat legacy), Apala, Fuji. African music uses polyrhythm, call-and-response, and communal participation.</p>
<h3>Voices & Instruments</h3>
<p>Voice types (high to low): soprano, mezzo-soprano, contralto (female); tenor, baritone, bass (male). Instrument families: strings, woodwind, brass, percussion. Traditional Nigerian instruments: talking drum, ekwe, ogene, shekere, udu.</p>`,

  technical: `<h2>📏 Technical Drawing — Study Guide</h2>
<h3>Drawing Equipment</h3>
<p>Pencils (H = hard, B = soft, HB = medium), compass (circles/arcs), protractor (angles), set squares (30°/60° and 45°), T-square, French curves, drawing board, ruler. Use sharp pencils for precision.</p>
<h3>Types of Lines</h3>
<p>Continuous thick: visible outlines. Continuous thin: dimension/projection lines. Dashed thin: hidden features. Chain thin: centre lines. Chain thin with thick ends: cutting planes. Correct line types are essential for professional drawings.</p>
<h3>Orthographic Projection</h3>
<p>Shows an object in 2D from multiple views. First-angle (European): front view top-left, plan below, side view to the left. Third-angle (American): opposite arrangement. Always label views and include a title block with scale, name, date.</p>
<h3>Isometric Drawing</h3>
<p>3D representation. Horizontal lines drawn at 30° from the baseline. Height drawn vertically. Circles become ellipses. Good for visualising 3D objects without distortion.</p>
<h3>Geometric Constructions</h3>
<p>Bisecting a line: draw equal arcs from both ends, connect intersections. Bisecting an angle: draw arc from vertex, equal arcs from intersections. Constructing perpendicular, parallel lines, regular polygons (triangle, square, pentagon, hexagon).</p>`,

  data: `<h2>🖥️ Data Processing — Study Guide</h2>
<h3>Spreadsheets</h3>
<p>Microsoft Excel organises data in rows (1, 2, 3…) and columns (A, B, C…). Cell reference: column letter + row number (e.g. B3). Formulas begin with =. Key functions: SUM, AVERAGE, COUNT, MAX, MIN, IF. Charts: bar, pie, line, scatter.</p>
<h3>Word Processing</h3>
<p>Microsoft Word for creating documents. Features: formatting (bold, italic, underline), paragraph alignment, headers/footers, mail merge, spell check, tables. Save formats: .docx, .pdf. Keyboard shortcuts: Ctrl+C (copy), Ctrl+V (paste), Ctrl+Z (undo).</p>
<h3>Databases</h3>
<p>A database stores structured data. Tables contain records (rows) and fields (columns). Primary key uniquely identifies each record. Queries retrieve specific data. Forms for data entry. Reports summarise data. Microsoft Access is a popular DBMS.</p>
<h3>Internet & Networks</h3>
<p>Internet is a global network. HTTP (web pages), SMTP (email), FTP (file transfer). URL: web address. Browser: Chrome, Firefox, Edge. Search engines: Google, Bing. Email composition: To, CC, BCC, Subject, Body, Attachment.</p>
<h3>Data Security</h3>
<p>Passwords should be strong (mix of letters, numbers, symbols). Backup data regularly. Antivirus software protects against malware. Phishing: fraudulent emails stealing information. Never share passwords. Use two-factor authentication (2FA).</p>`,

  finacct: `<h2>💰 Financial Accounting — Study Guide</h2>
<h3>Partnership Accounts</h3>
<p>Partnership: 2–20 persons in business together. Partnership agreement covers profit-sharing, salary, interest on capital/drawings. Appropriation account divides net profit: partners' salaries + interest on capital + remaining profit per ratio. Current accounts track each partner's share.</p>
<h3>Company Accounts</h3>
<p>Limited companies issue shares: ordinary shares (voting rights, variable dividend) and preference shares (fixed dividend, priority). Share capital: authorised (maximum allowed) vs issued (actually sold). Retained profit (reserves) stays in the business.</p>
<h3>Ratio Analysis</h3>
<p>Profitability: Gross Profit Margin = Gross Profit ÷ Sales × 100. Net Profit Margin = Net Profit ÷ Sales × 100. ROCE = Net Profit ÷ Capital Employed × 100. Liquidity: Current Ratio = Current Assets ÷ Current Liabilities. Acid Test = (Current Assets − Stock) ÷ Current Liabilities.</p>
<h3>Capital Expenditure vs Revenue</h3>
<p>Capital expenditure: buying fixed assets (building, machinery). Revenue expenditure: day-to-day costs (salaries, rent, repairs). Capital expenditure appears on the balance sheet; revenue expenditure goes through the income statement.</p>
<h3>Manufacturing Accounts</h3>
<p>For manufacturing companies: Prime Cost = Direct Materials + Direct Labour + Direct Expenses. Factory Cost = Prime Cost + Factory Overhead. Cost of Production is then used in the Trading Account to calculate gross profit.</p>`,

  yoruba: `<h2>🗣️ Yoruba — Ìtọsọna Ẹ̀kọ́</h2>
<h3>Ìpilẹ̀ṣẹ̀ Ede Yoruba</h3>
<p>Ede Yoruba jẹ ẹ̀yọ ede tó jẹ́ ti àwọn ènìyàn Yoruba ní Guusu-Iwọ-Oòrùn Naijiria, Benin Republic, àti Togo. Àwọn ẹyọ ọrọ mẹta pàtàkì: Orúkọ (noun), Ìṣe (verb), Àpejúwe (adjective/adverb).</p>
<h3>Ohun Ìtumọ̀ (Tones)</h3>
<p>Ede Yoruba jẹ ede ohun. Ohun mẹta wà: dó (high tone — ‐ marking), rè (low tone — ̀ marking), mi (mid tone — unmarked). Ìyípadà ohun ń yí ìtumọ̀ ọ̀rọ̀ padà. Àpẹẹrẹ: 'ewé' (leaf), 'ẹwẹ' (skin disease) — ohun yatọ̀.</p>
<h3>Àkọsilẹ̀ Yoruba</h3>
<p>Àfọwọkọ Yoruba ní lẹ́tà àkànṣe bí: ẹ, ọ, ṣ, gb. Àpẹẹrẹ ọrọ̀: ilé (house), omi (water), orí (head), ìwé (book), ọkọ (husband/farm tool), àjọ (gathering).</p>
<h3>Ewì àti Àlọ</h3>
<p>Oriki: àpọ̀jùwe tó ń yin ènìyàn tàbí ìlú. Àlọ (folktales): ọ̀rọ̀ ìtàn àgbàyanu tó ní ẹ̀kọ́. Owe (proverbs): ọgbọ́n àgbà tó tọ́ ní ìmọ̀ àti ìhùwàsí. Orin (songs): ṣe pàtàkì nínú ìjọba àti àṣà.</p>
<h3>Ìpò Àti Ìsọ̀rí Àwọn Orúkọ</h3>
<p>Orúkọ amúbólùwábi: Adéọlá, Títilayọ̀. Orúkọ àṣà: Kẹ́hìndé (2nd of twins), Táíwò (1st of twins). Orúkọ àwọn Ọrìṣà: Ṣàngó, Ọya, Ògún. Orúkọ ìbílẹ̀ ń sọ ìtàn ìran.</p>`,

  igbo: `<h2>🗣️ Igbo — Ntuziaka Ọmụmụ</h2>
<h3>Ntọala Asụsụ Igbo</h3>
<p>Asụsụ Igbo bụ asụsụ ndị Igbo bi na ndịda ọwụwa anyanwụ Naịjịrịa. Ọ nwere ụdị asụsụ dị iche iche (dialects): Owerri, Onitsha, Abrị, Ngwa, na ndị ọzọ. Asụsụ Igbo Izugbe (Standard Igbo) ewere maka akwụkwọ na ọrụ.</p>
<h3>Ụdị Mkpọtụ</h3>
<p>Asụsụ Igbo nwere ụda olu (tones): olu elu (high), olu ala (low), na ntọnụ (mid/downstep). Otu mkpọtụ nwere ike ịgbanwe ihe okwu pụtara. Àpẹẹrẹ: akwa (cry/cloth/egg/bed — ọ dapụtara n'olu).</p>
<h3>Akụkọ Ifo na Ọmụmaatụ</h3>
<p>Akụkọ ifo (folktales) na-akọwa ihe mere n'oge ochie. Ha na-amụta mmadụ ọmụmaatụ na ọdịnala. Ilu (proverbs) dị mkpa na asụsụ Igbo: "Onye wetara oji wetara ndụ" pụtara kola nut dị nsọ. Egwu (songs) na-emeputa obi na mmekọrịta.</p>
<h3>Ọdịnala Igbo</h3>
<p>Ịgba nkwụ (traditional marriage), Ịgba ọjị (kola nut ceremony), Onwa Asaa, Awọnjọ, na mmemme ndị ọzọ bụ akụkụ nke ọdịnala Igbo. Chi bụ mmụọ nche nke onye ọ bụla. Ọha na eze (community governance) dị mkpa n'ime ụlọ ọgbụgba ndụ Igbo.</p>
<h3>Mkpụrụ Okwu na Usoro Ahịrịokwu</h3>
<p>Mkpụrụ okwu Igbo: noun (aha), verb (ngwaa), adjective (nkọwa aha), adverb (nkọwa ngwaa). Ahịrịokwu Igbo sochie usoro: ọ bụ onye? ọ bụ gịnị? ọ ọ bụ? Mwepụta (negation): a naghị, ọ dịghị.</p>`,

  hausa: `<h2>🗣️ Hausa — Jagoran Karatu</h2>
<h3>Tushen Harshen Hausa</h3>
<p>Harshen Hausa shine harshe mafi yaɗuwa a Arewacin Najeriya kuma ana magana da shi a Nijar, Ghana, Cameroon, da sauran ƙasashe. Ana rubuta shi da haruffa na Latin (mai sauƙin koyo) da kuma Ajami (rubutun Larabci).</p>
<h3>Sauti da Tsarin Kalmomi</h3>
<p>Hausa tana da dogayen baƙaƙe da gajere, da kuma sautunan musamman kamar: ɗ, ƙ, ɓ, ts. Waɗannan sautunan suna bambanta kalmomi. Misali: 'baki' (mouth) da 'baƙi' (black) ba ɗaya bane.</p>
<h3>Adabin Hausa</h3>
<p>Waƙar baka (oral poetry) tana da nau'i-nau'i: waƙar siyasa, waƙar soyayya, waƙar yabo. Tatsuniya (folktale) tana fara da: "Ga ta, ga ta nan". Karin magana (proverbs): "Haƙuri maganin duniya." Rubutattun labarai: Magana Jari Ce ta Abubakar Imam.</p>
<h3>Nahawun Hausa</h3>
<p>Suna (noun), fi'ili (verb), sifa (adjective), baki (adverb). Jimla ta yau da kullum: Mai aikin (subject) + aikin (verb) + mai karɓa (object). Misali: Audu ya ci abinci (Audu ate food). Lokaci: yanzu (present), da (past), gobe (future).</p>
<h3>Tarihin Al'adu Hausa</h3>
<p>Al'adun Hausa sun haɗa da: aure (marriage), suna bikin suna (naming ceremony), bikin girbi. Musulunci yana da tasiri mai ƙarfi a rayuwar Hausawa tun ƙarni na 14. Masarautu kamar Kano, Sokoto, Katsina sun kasance cibiyoyin al'adu da kasuwanci.</p>`,

  basictech: `<h2>🔧 Basic Technology — Study Guide</h2>
<h3>Simple Machines</h3>
<p>Six simple machines: lever, pulley, wheel and axle, inclined plane, wedge, screw. They multiply force (mechanical advantage = load ÷ effort). Classes of levers differ by where fulcrum, load, and effort are placed. Pulleys change direction of force or multiply it.</p>
<h3>Electricity Basics</h3>
<p>Electric current (measured in Amperes) flows in a closed circuit. Voltage (Volts) is the push. Resistance (Ohms) opposes flow. Ohm's Law: V = IR. Series circuit: same current, voltages add. Parallel circuit: same voltage, currents add. Fuses and circuit breakers protect circuits.</p>
<h3>Workshop Safety</h3>
<p>PPE (Personal Protective Equipment): goggles, gloves, apron, safety shoes. Rules: no running, keep tools clean and sharp, store properly, never use damaged tools, report accidents. Fire safety: know location of extinguisher; electrical fires need CO₂, not water.</p>
<h3>Materials & Processes</h3>
<p>Metals: ferrous (contain iron, e.g. steel) and non-ferrous (e.g. aluminium, copper). Wood types: hardwood (mahogany, teak), softwood (pine, cedar). Processes: measuring, marking, cutting, drilling, filing, joining (nailing, screwing, welding, soldering, gluing).</p>
<h3>Energy Sources</h3>
<p>Renewable: solar, wind, hydro, biomass. Non-renewable: coal, oil, natural gas. Nigeria uses oil heavily but is developing solar. Energy conversion: electrical → mechanical (motor), mechanical → electrical (generator), chemical → electrical (battery).</p>`,

  literature: `<h2>📚 Literature in English — Study Guide</h2>
<h3>Literary Genres</h3>
<p>Prose (fiction and non-fiction): novels, short stories. Poetry: lyric, narrative, dramatic. Drama: tragedy, comedy, tragicomedy. Each has distinct features. Prose follows natural speech; poetry uses rhythm, metre, and imagery; drama is meant to be performed.</p>
<h3>Literary Devices</h3>
<p>Simile: comparison using "like" or "as". Metaphor: direct comparison ("he is a lion"). Personification: giving human qualities to non-human things. Alliteration: repeated initial sounds. Irony: saying the opposite of what you mean. Symbolism: objects representing deeper meaning. Foreshadowing: hints of future events.</p>
<h3>Narrative Techniques</h3>
<p>First-person narration (I/we): intimate, limited viewpoint. Third-person omniscient: narrator knows all. Third-person limited: follows one character. Flashback (analepsis): returning to earlier events. Stream of consciousness: thoughts as they flow. Dialogue reveals character and advances plot.</p>
<h3>African Literature</h3>
<p>Key Nigerian authors: Chinua Achebe (Things Fall Apart, Arrow of God), Wole Soyinka (Death and the King's Horseman — Nobel Prize), J.P. Clark, Cyprian Ekwensi, Ben Okri, Chimamanda Ngozi Adichie. Themes: colonialism, identity, tradition vs. modernity, corruption.</p>
<h3>Drama Elements</h3>
<p>Protagonist (hero), antagonist (villain), chorus, soliloquy (alone on stage), aside (to audience), stage directions, acts and scenes. Tragedy: hero falls due to hamartia (fatal flaw). Comedy: light-hearted, happy ending. Dramatic irony: audience knows more than characters.</p>`,
};

// ================================================
// ADMIN PANEL DETECTION
// ================================================
// Admin is at admin.html — detected by URL
if (window.location.pathname.includes("admin")) {
  document.body.innerHTML = "<p style='text-align:center;padding:3rem;font-family:sans-serif'>Access admin panel at admin.html</p>";
}
// App startup is handled by the IIFE above — no extra load listener needed.