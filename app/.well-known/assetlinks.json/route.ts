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
  // Play App Signing key: what installs from Google Play are signed with. Read from
  // Play's own signed universal APK (apksigner verify --print-certs), Dec 25 2026; the
  // fingerprint first copied from Play Console (B9:00:EA…) did not match the installs.
  "52:75:0A:4B:A2:92:DD:21:08:60:86:12:75:20:79:8D:4B:E4:10:C2:F1:1F:F3:7D:11:77:37:A2:1D:43:81:7C",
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
