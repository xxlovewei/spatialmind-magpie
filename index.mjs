// SpatialMind provider plugin for magpie.
//
// This is the OpenCode-style provider plugin that runs on Bun. It signs in to
// SpatialMind's cloud (spatial-mind.daspatial.com) so magpie can:
//   - press SpatialMind's daily check-in (签到) automatically once a Beijing
//     day, and show the result on the account's Usage card, and
//   - show the account's credit balance (积分) as a wallet window.
//
// It does NOT expose SpatialMind's own chat models as a magpie provider: those
// are served to agents by the separate `spatialmind.agent.js` agent plugin
// (see README). The two live in one package, like agent-kimi-desktop.

import { createServer } from "node:http"
import { randomBytes, createHash } from "node:crypto"

// SpatialMind's cloud admin base (region cn). The desktop app uses the same
// address (`SPATIALMIND_ADMIN_URL`). Overridable if a deployment points
// elsewhere, but the packaged app's region is cn.
const ADMIN = "https://spatial-mind.daspatial.com/api/admin"
const CLIENT_ID = "spatialmind-desktop"

// OAuth token lifetime the server grants (900s); we mark the sign-in as
// expiring a little earlier so magpie renews it in time.
const EXPIRES_MS = 900 * 1000
const LEAD_MS = 60 * 1000

// exchangeToken POSTs /oauth/token and returns the parsed body.
async function exchangeToken(params) {
  const res = await fetch(`${ADMIN}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  })
  if (!res.ok) throw new Error(`token exchange answered HTTP ${res.status}`)
  const body = await res.json()
  if (!body?.access_token) throw new Error("token exchange sent back no access token")
  return body
}

// billing calls one of the admin billing endpoints with the user's access
// token (the admin keeps billing data user-scoped from that JWT). The admin
// answers a `{success, code, data}` envelope; `unwrap` below takes `.data`.
async function billing(method, path, access) {
  const res = await fetch(`${ADMIN}${path}`, {
    method,
    headers: { authorization: `Bearer ${access}` },
  })
  if (!res.ok) throw Object.assign(new Error(`billing ${path} answered HTTP ${res.status}`), { status: res.status })
  const body = await res.json()
  if (body && typeof body === "object" && "data" in body) {
    if (body.success === false || (body.code != null && body.code !== 200)) {
      throw Object.assign(new Error(body.message || "billing request failed"), { status: res.status, code: body.code })
    }
    return body.data
  }
  return body
}

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0)

export default async function SpatialMindPlugin() {
  return {
    // The provider id is "spatialmind": it is the account this plugin signs
    // in to, whose daily check-in magpie runs. It has no models of its own,
    // so it appears only as a sign-in (check-in + credits), not in an
    // agent's model list.
    auth: {
      provider: "spatialmind",
      // magpie renews a little before the access token ends.
      refreshLead: LEAD_MS,

      async refresh(auth) {
        if (auth?.type !== "oauth" || !auth.refresh) return undefined
        try {
          const body = await exchangeToken({ grant_type: "refresh_token", refresh_token: auth.refresh })
          return {
            access: body.access_token,
            refresh: body.refresh_token ?? auth.refresh,
            expires: Date.now() + EXPIRES_MS,
          }
        } catch (e) {
          throw new Error(`SpatialMind token refresh: ${e?.message ?? e}`)
        }
      },

      methods: [
        {
          type: "oauth",
          label: "SpatialMind account (browser)",
          async authorize() {
            // PKCE, as the desktop app sends it.
            const verifier = randomBytes(32).toString("base64url")
            const challenge = createHash("sha256").update(verifier).digest("base64url")
            const state = randomBytes(16).toString("base64url")

            // A loopback server receives the redirect the admin sends back to
            // http://127.0.0.1:<port>/callback?code=…&state=…. We bind first so
            // we know the port before building the authorize URL.
            let code = null
            let settled = false
            let server = null
            const gotCode = new Promise((resolve, reject) => {
              server = createServer((req, res) => {
                let u
                try {
                  u = new URL(req.url, "http://127.0.0.1")
                } catch {
                  res.writeHead(400).end()
                  return
                }
                if (u.pathname !== "/callback") {
                  res.writeHead(404).end()
                  return
                }
                if (settled) {
                  res.writeHead(200).end()
                  return
                }
                settled = true
                res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
                res.end("<html><body>You can close this tab and return to magpie.</body></html>")
                server.close()
                if (u.searchParams.get("state") !== state) {
                  reject(new Error("sign-in state mismatch"))
                  return
                }
                const c = u.searchParams.get("code")
                if (!c) {
                  reject(new Error(u.searchParams.get("error") || "no code in callback"))
                  return
                }
                code = c
                resolve()
              })
              server.on("error", reject)
              server.listen(0, "127.0.0.1")
            })

            // Wait for the server to be bound so we know its port.
            const port = await new Promise((resolve, reject) => {
              server.once("listening", () => resolve(server.address().port))
              server.once("error", reject)
            })

            const url = new URL(`${ADMIN}/oauth/authorize`)
            url.searchParams.set("response_type", "code")
            url.searchParams.set("client_id", CLIENT_ID)
            url.searchParams.set("code_challenge", challenge)
            url.searchParams.set("code_challenge_method", "S256")
            url.searchParams.set("state", state)
            url.searchParams.set("redirect_uri", `http://127.0.0.1:${port}/callback`)

            return {
              url: url.toString(),
              instructions: "Sign in to SpatialMind in the browser; this finishes by itself.",
              method: "auto",
              async callback() {
                try {
                  // Wait for the browser redirect (or the loopback server to
                  // reject it), then exchange the code.
                  await gotCode
                  const body = await exchangeToken({
                    grant_type: "authorization_code",
                    code,
                    client_id: CLIENT_ID,
                    code_verifier: verifier,
                    redirect_uri: `http://127.0.0.1:${port}/callback`,
                  })
                  const who = decodeWho(body.access_token)
                  return {
                    type: "success",
                    access: body.access_token,
                    refresh: body.refresh_token ?? "",
                    expires: Date.now() + EXPIRES_MS,
                    accountId: who?.sub || who?.name || who?.email || "SpatialMind",
                  }
                } catch (e) {
                  return { type: "failed", error: e?.message ?? String(e) }
                }
              },
            }
          },
        },
      ],

      // The daily check-in (签到). magpie runs it once a Beijing day per
      // account while its check-in switch is on, and the Settings button asks
      // right away.
      async checkin(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "oauth" || !auth.access) {
          return { outcome: "failed", message: "not signed in" }
        }
        try {
          const status = await billing("GET", "/api/billing/rewards/checkin/status", auth.access)
          if (!status || status.enabled === false) {
            return { outcome: "inactive", message: "check-in isn't available" }
          }
          if (status.checkedIn) {
            const credit = num(status.todayCredits)
            const streak = num(status.streakDays)
            return {
              outcome: "done",
              ...(credit > 0 ? { credit } : {}),
              ...(streak > 0 ? { streak } : {}),
            }
          }
          const result = await billing("POST", "/api/billing/rewards/checkin", auth.access)
          const credit = num(result?.credits)
          const streak = num(result?.streakDays)
          if (result?.alreadyCheckedIn) {
            return { outcome: "done", ...(credit > 0 ? { credit } : {}) }
          }
          return {
            outcome: "claimed",
            ...(credit > 0 ? { credit } : {}),
            ...(streak > 0 ? { streak } : {}),
          }
        } catch (e) {
          if (e?.status === 401) return { outcome: "failed", message: "sign in to SpatialMind again" }
          // A transient failure: magpie asks again later.
          return { outcome: "failed", message: e?.message ?? String(e) }
        }
      },

      // The credit balance (积分), shown as a wallet window on the Usage card.
      async usage(getAuth) {
        const auth = await getAuth()
        if (auth?.type !== "oauth" || !auth.access) return { error: "not signed in", signIn: "kept" }
        try {
          const bal = await billing("GET", "/api/billing/credits/balance", auth.access)
          const balance = num(bal?.availableBalanceCredits ?? bal?.availableBalance)
          return {
            plan: "SpatialMind",
            windows: [{ name: "积分", balance, unit: "积分" }],
          }
        } catch (e) {
          return { error: e?.message ?? String(e), signIn: e?.status === 401 ? "expired" : "kept" }
        }
      },
    },
  }
}

// decodeWho reads the sub/name/email claims from the platform JWT, for a
// human-readable account name.
function decodeWho(token) {
  try {
    const parts = String(token).split(".")
    if (parts.length !== 3) return null
    return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"))
  } catch {
    return null
  }
}
