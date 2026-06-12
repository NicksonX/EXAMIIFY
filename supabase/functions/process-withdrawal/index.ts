// ================================================
// EXAMIFY — Supabase Edge Function
// File: supabase/functions/process-withdrawal/index.ts
//
// Deposits  → Paystack (already working in script.js)
// Withdrawals → Flutterwave (no approval needed)
// ================================================

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

// Set these in Supabase Dashboard → Project Settings → Edge Functions → Secrets
const FLW_SECRET_KEY   = Deno.env.get("FLW_SECRET_KEY") ?? "";   // Flutterwave secret key
const SUPABASE_URL     = Deno.env.get("SUPABASE_URL") ?? "";
const SUPABASE_SVC_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

const cors = {
  "Access-Control-Allow-Origin":  "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  try {
    const { withdrawalId, userId, amount, bankName, acctNum, acctName } = await req.json();

    // ---- Validate ----
    if (!withdrawalId || !userId || !amount || !acctNum || !acctName || !bankName) {
      return json({ success: false, error: "Missing required fields" }, 400);
    }
    if (amount < 500) {
      return json({ success: false, error: "Minimum withdrawal is ₦500" }, 400);
    }

    // ---- Get bank code ----
    const bankCode = getBankCode(bankName);
    if (!bankCode) {
      return json({ success: false, error: `Bank not recognised: ${bankName}. Contact support.` }, 400);
    }

    // ---- Initiate Flutterwave transfer ----
    const reference = `EXW_${withdrawalId}_${Date.now()}`;

    const transferRes = await fetch("https://api.flutterwave.com/v3/transfers", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${FLW_SECRET_KEY}`,
        "Content-Type":  "application/json",
      },
      body: JSON.stringify({
        account_bank:    bankCode,
        account_number:  acctNum,
        amount:          amount,          // Flutterwave uses Naira directly (not kobo)
        narration:       `Examify withdrawal`,
        currency:        "NGN",
        reference:       reference,
        callback_url:    `${SUPABASE_URL}/functions/v1/process-withdrawal/callback`,
        debit_currency:  "NGN",
        beneficiary_name: acctName,
      }),
    });

    const transferData = await transferRes.json();
    console.log("Flutterwave response:", JSON.stringify(transferData));

    // ---- Handle response ----
    if (transferData.status === "success") {
      const flwStatus = transferData.data?.status; // NEW, PENDING, SUCCESSFUL, FAILED

      const dbStatus = (flwStatus === "SUCCESSFUL" || flwStatus === "success")
        ? "paid"
        : "processing";

      await updateWithdrawal(withdrawalId, dbStatus, transferData.data?.id ?? null);

      return json({
        success:    true,
        status:     flwStatus,
        message:    dbStatus === "paid"
          ? "✅ Money sent to your bank!"
          : "⏳ Transfer initiated — arrives within minutes",
        reference:  reference,
      });

    } else {
      // Transfer failed
      await updateWithdrawal(withdrawalId, "failed", null);
      return json({
        success: false,
        error:   transferData.message || "Transfer failed",
        refund:  true,
      }, 400);
    }

  } catch (err) {
    console.error("Edge function error:", err);
    return json({ success: false, error: "Server error. Your request is saved." }, 500);
  }
});

// ---- Update withdrawal in Supabase ----
async function updateWithdrawal(id: string, status: string, flwRef: any) {
  if (!SUPABASE_URL || !SUPABASE_SVC_KEY) return;
  try {
    await fetch(`${SUPABASE_URL}/rest/v1/withdrawals?id=eq.${id}`, {
      method:  "PATCH",
      headers: {
        "Content-Type":  "application/json",
        "apikey":        SUPABASE_SVC_KEY,
        "Authorization": `Bearer ${SUPABASE_SVC_KEY}`,
        "Prefer":        "return=minimal",
      },
      body: JSON.stringify({
        status,
        flw_ref:      flwRef,
        processed_at: new Date().toISOString(),
      }),
    });
  } catch (e) {
    console.error("DB update failed:", e);
  }
}

// ---- Nigerian bank codes for Flutterwave ----
function getBankCode(bankName: string): string | null {
  const banks: Record<string, string> = {
    "access bank":                   "044",
    "citibank":                      "023",
    "ecobank":                       "050",
    "fidelity bank":                 "070",
    "first bank":                    "011",
    "first bank of nigeria":         "011",
    "fcmb":                          "214",
    "first city monument bank":      "214",
    "globus bank":                   "00103",
    "guaranty trust bank":           "058",
    "gtbank":                        "058",
    "gtb":                           "058",
    "heritage bank":                 "030",
    "jaiz bank":                     "301",
    "keystone bank":                 "082",
    "kuda bank":                     "50211",
    "kuda":                          "50211",
    "moniepoint":                    "50515",
    "opay":                          "999992",
    "palmpay":                       "999991",
    "polaris bank":                  "076",
    "providus bank":                 "101",
    "stanbic ibtc":                  "221",
    "standard chartered":            "068",
    "sterling bank":                 "232",
    "suntrust bank":                 "100",
    "union bank":                    "032",
    "united bank for africa":        "033",
    "uba":                           "033",
    "unity bank":                    "215",
    "wema bank":                     "035",
    "alat by wema":                  "035",
    "zenith bank":                   "057",
    "zenith":                        "057",
  };

  const key = bankName.toLowerCase().trim();

  // Direct match first
  if (banks[key]) return banks[key];

  // Partial match
  for (const [name, code] of Object.entries(banks)) {
    if (key.includes(name) || name.includes(key)) return code;
  }

  return null;
}

// ---- JSON response helper ----
function json(data: object, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}