import { NextResponse } from "next/server";
import { ANDROID_PACKAGE } from "@/lib/widget";

export const dynamic = "force-dynamic";

/**
 * Digital Asset Links: tells Android that the DIALED app may show this
 * site full screen, with no browser bar (a Trusted Web Activity). The
 * fingerprints are the app's signing certificates: Google Play's app-signing
 * key, and the upload key for builds installed by hand. They're public.
 * More can be added in ANDROID_CERT_SHA256 (comma-separated) without a code change.
 */
const FINGERPRINTS: string[] = [
  // Play App Signing key: what installs from Google Play are signed with.
  "B9:00:EA:5C:DB:5E:8C:94:8A:8B:B1:23:39:7C:89:9D:AE:8E:46:8C:D1:6D:2B:FE:C8:20:C7:98:F5:01:38:F3",
  // Upload key (builds installed by hand, and what CI signs with).
  "50:3A:07:75:61:68:C5:DF:48:0C:44:84:0E:E7:D5:9F:A3:CB:6E:FB:BC:52:F1:73:AB:CF:44:31:E9:0E:25:A8",
];

export function GET() {
  const extra = (process.env.ANDROID_CERT_SHA256 ?? "").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
  const fingerprints = Array.from(new Set([...FINGERPRINTS, ...extra]));
  return NextResponse.json(
    fingerprints.length
      ? [
          {
            relation: ["delegate_permission/common.handle_all_urls"],
            target: { namespace: "android_app", package_name: ANDROID_PACKAGE, sha256_cert_fingerprints: fingerprints },
          },
        ]
      : [],
    { headers: { "Cache-Control": "public, max-age=3600" } }
  );
}
