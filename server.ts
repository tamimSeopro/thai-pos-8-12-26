import express from "express";
import type { Request, Response, NextFunction } from "express";
import path from "path";
import crypto from "crypto";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import dotenv from "dotenv";

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.disable("x-powered-by");
app.set("trust proxy", 1);

// 1. Security Headers Middleware (iframe-compatible for preview & strict HSTS on HTTPS)
app.use((req: Request, res: Response, next: NextFunction) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");

  const isHttps =
    req.secure ||
    (typeof req.headers["x-forwarded-proto"] === "string" &&
      req.headers["x-forwarded-proto"].split(",")[0].trim() === "https");

  if (isHttps) {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
});

// 2. Explicit CORS Origin Allowlist for API Routes (No wildcard *)
function getAllowedOrigins(req: Request): Set<string> {
  const allowed = new Set<string>();

  if (process.env.APP_URL) {
    try {
      allowed.add(new URL(process.env.APP_URL).origin);
    } catch {
      // ignore invalid APP_URL
    }
  }

  if (process.env.ALLOWED_ORIGINS) {
    for (const raw of process.env.ALLOWED_ORIGINS.split(",")) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      try {
        allowed.add(new URL(trimmed).origin);
      } catch {
        // ignore invalid origin
      }
    }
  }

  const forwardedHost =
    (typeof req.headers["x-forwarded-host"] === "string"
      ? req.headers["x-forwarded-host"].split(",")[0].trim()
      : undefined) || req.headers.host;

  if (forwardedHost) {
    allowed.add(`https://${forwardedHost}`);
    allowed.add(`http://${forwardedHost}`);
  }

  return allowed;
}

app.use("/api", (req: Request, res: Response, next: NextFunction) => {
  const origin = req.headers.origin;
  if (origin) {
    const allowed = getAllowedOrigins(req);
    if (!allowed.has(origin)) {
      return res.status(403).json({
        success: false,
        message: "Origin not allowed.",
      });
    }
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization,X-Requested-With");
  }

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }
  next();
});

// 3. Sliding-Window IP Rate Limiter Middleware
interface RateEntry {
  count: number;
  resetAt: number;
}

function createRateLimiter(maxRequests: number, windowMs: number) {
  const store = new Map<string, RateEntry>();

  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of store.entries()) {
      if (now >= entry.resetAt) {
        store.delete(key);
      }
    }
  }, Math.min(windowMs, 60_000));
  timer.unref();

  return (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    const now = Date.now();
    const existing = store.get(ip);

    if (!existing || now >= existing.resetAt) {
      store.set(ip, { count: 1, resetAt: now + windowMs });
      return next();
    }

    existing.count += 1;
    if (existing.count > maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader("Retry-After", String(retryAfterSec));
      return res.status(429).json({
        success: false,
        message: "Too many requests. Please wait and try again later.",
      });
    }

    return next();
  };
}

const generalApiLimiter = createRateLimiter(120, 15 * 60 * 1000);
const adminApiLimiter = createRateLimiter(20, 15 * 60 * 1000);

app.use("/api", generalApiLimiter);
app.use(express.json({ limit: "100kb" }));

// 4. Input Validation Schema for Admin User Creation
const createUserSchema = z.object({
  email: z
    .string()
    .trim()
    .email("Invalid email format")
    .max(120)
    .optional(),
  username: z
    .string()
    .trim()
    .min(3, "Username must be at least 3 characters")
    .max(32, "Username must be at most 32 characters")
    .regex(/^[a-zA-Z0-9._-]+$/, "Username contains invalid characters"),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(128, "Password must be at most 128 characters"),
  role: z.enum(["store_admin", "moderator"]).default("moderator"),
  storeId: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-zA-Z0-9_-]+$/, "Invalid store identifier")
    .optional(),
  name: z
    .string()
    .trim()
    .min(1, "Name is required")
    .max(100, "Name is too long"),
});

function timingSafeMatch(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, "utf8");
  const bBuf = Buffer.from(b, "utf8");
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

// 5. Protected Admin User Provisioning Endpoint
app.post("/api/admin/create-user", adminApiLimiter, async (req: Request, res: Response) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({
        success: false,
        message: "Authentication required.",
      });
    }
    const token = authHeader.slice(7).trim();
    if (!token) {
      return res.status(401).json({
        success: false,
        message: "Authentication required.",
      });
    }

    const parsed = createUserSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        message: "Invalid request payload.",
        errors: parsed.error.issues.map((issue) => ({
          field: issue.path.join("."),
          message: issue.message,
        })),
      });
    }

    const { email, username, password, role, storeId, name } = parsed.data;
    const supabaseUrl = process.env.VITE_SUPABASE_URL;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !serviceRoleKey) {
      return res.status(503).json({
        success: false,
        message: "Cloud provisioning service is not configured.",
      });
    }

    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });

    // Verify caller authorization (either server admin secret or verified Supabase admin JWT)
    let isAuthorized = false;
    let callerRole: string | undefined;
    let callerStoreId: string | undefined;

    const provisionSecret = process.env.ADMIN_PROVISION_SECRET;
    if (provisionSecret && timingSafeMatch(token, provisionSecret)) {
      isAuthorized = true;
      callerRole = "super_admin";
    } else {
      const { data: callerData, error: callerErr } = await supabaseAdmin.auth.getUser(token);
      if (!callerErr && callerData?.user) {
        const meta = callerData.user.app_metadata || callerData.user.user_metadata || {};
        callerRole = typeof meta.role === "string" ? meta.role : undefined;
        callerStoreId = typeof meta.store_id === "string" ? meta.store_id : undefined;
        if (callerRole === "super_admin" || callerRole === "store_admin") {
          isAuthorized = true;
        }
      }
    }

    if (!isAuthorized) {
      return res.status(403).json({
        success: false,
        message: "Insufficient permissions.",
      });
    }

    // Store admins may only create moderators for their own store
    if (callerRole === "store_admin") {
      if (role !== "moderator" || (callerStoreId && storeId && storeId !== callerStoreId)) {
        return res.status(403).json({
          success: false,
          message: "Store administrators can only provision staff within their own store.",
        });
      }
    }

    const { data, error } = await supabaseAdmin.auth.admin.createUser({
      email: email || `${username.toLowerCase()}@thaiglasspos.local`,
      password,
      email_confirm: true,
      app_metadata: {
        role,
        store_id: storeId || callerStoreId,
      },
      user_metadata: {
        username,
        role,
        store_id: storeId || callerStoreId,
        full_name: name,
      },
    });

    if (error) {
      console.error("Supabase Admin createUser failed:", error.message);
      return res.status(400).json({
        success: false,
        message: "Unable to create user account. Please verify inputs and try again.",
      });
    }

    return res.status(201).json({
      success: true,
      mode: "supabase_service_role",
      userId: data.user?.id,
      message: "User account provisioned successfully.",
    });
  } catch (err) {
    console.error("Server error creating admin user:", err);
    return res.status(500).json({
      success: false,
      message: "Internal server error. Please try again later.",
    });
  }
});

// 6. Health Check Endpoint (non-sensitive status only)
app.get("/api/health", (_req: Request, res: Response) => {
  res.json({
    status: "ok",
  });
});

// 7. Unknown API route handler
app.use("/api", (_req: Request, res: Response) => {
  res.status(404).json({
    success: false,
    message: "API endpoint not found.",
  });
});

// 8. Clean JSON Error Handler (prevents leaking Express stack traces on malformed JSON)
app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (err instanceof SyntaxError && "body" in err) {
    return res.status(400).json({
      success: false,
      message: "Malformed JSON request body.",
    });
  }
  if (err) {
    console.error("Unhandled server error:", err);
    return res.status(500).json({
      success: false,
      message: "Internal server error.",
    });
  }
  next();
});

async function start() {
  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(
      "/assets",
      express.static(path.join(distPath, "assets"), {
        immutable: true,
        maxAge: "1y",
      })
    );
    app.use(express.static(distPath));
    app.use((_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

start();
