import QRCode from "qrcode";

/**
 * Reusable local SVG QR code renderer.
 * Only encodes the public shareable room URL (never includes player tokens).
 */
export async function renderQrSvg(url: string): Promise<string> {
  return QRCode.toString(url, {
    type: "svg",
    margin: 2,
    width: 220,
    errorCorrectionLevel: "M",
    color: {
      dark: "#101820",
      light: "#ffffff",
    },
  });
}

/**
 * Builds the shareable room URL preserving the hosted base path
 * (e.g. https://carlkcarlk.github.io/liars-dice/?room=ABCD23 or http://localhost:8787/?room=ABCD23).
 */
export function buildShareUrl(baseHref: string, roomId: string): string {
  const url = new URL(baseHref);
  url.search = "";
  url.hash = "";
  if (url.pathname.endsWith("/index.html")) {
    url.pathname = url.pathname.slice(0, -"index.html".length);
  }
  url.searchParams.set("room", roomId);
  return url.toString();
}
