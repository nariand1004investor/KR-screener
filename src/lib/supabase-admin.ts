import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let cachedClient: SupabaseClient | null = null;
let cachedConfigKey = "";

export function isSupabaseConfigured(): boolean {
  const url = process.env.SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  return Boolean(url && key);
}

export function getSupabaseAdmin(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL?.trim();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !serviceRoleKey) {
    return null;
  }

  const configKey = `${url}::${serviceRoleKey}`;
  if (cachedClient && cachedConfigKey === configKey) {
    return cachedClient;
  }

  cachedClient = createClient(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
  cachedConfigKey = configKey;
  return cachedClient;
}

export function isSupabaseTableMissingError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const errObj = error as { code?: unknown; message?: unknown; details?: unknown };
  const code = typeof errObj.code === "string" ? errObj.code : "";
  if (code === "42P01" || code === "PGRST205" || code === "PGRST202") {
    return true;
  }

  const msg = `${typeof errObj.message === "string" ? errObj.message : ""} ${
    typeof errObj.details === "string" ? errObj.details : ""
  }`.toLowerCase();

  return (
    msg.includes("does not exist") ||
    msg.includes("could not find the table") ||
    msg.includes("schema cache")
  );
}

export function isSupabaseRpcMissingError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const errObj = error as { code?: unknown; message?: unknown; details?: unknown };
  const code = typeof errObj.code === "string" ? errObj.code : "";
  if (code === "PGRST202" || code === "42883") {
    return true;
  }

  const msg = `${typeof errObj.message === "string" ? errObj.message : ""} ${
    typeof errObj.details === "string" ? errObj.details : ""
  }`.toLowerCase();

  return (
    msg.includes("could not find the function") ||
    msg.includes("schema cache") ||
    msg.includes("does not exist")
  );
}
