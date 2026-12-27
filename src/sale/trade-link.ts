/**
 * A buyer's trade link, as the extension will open it. The API's answer is not taken as given:
 * only `https://steamcommunity.com/tradeoffer/new/?partner=<digits>&token=<letters>` is opened,
 * and it is opened as rebuilt here from those two values, never as the string that came.
 */
const PARTNER = /^[1-9][0-9]{0,9}$/;
const TOKEN = /^[A-Za-z0-9_-]{1,32}$/;
const MAX_ACCOUNT_ID = 4_294_967_295;

export interface SteamTradeLink {
  readonly url: string;
  readonly partnerAccountId: number;
  readonly token: string;
}

export function steamTradeLink(text: string): SteamTradeLink | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname !== 'steamcommunity.com' || url.port !== '') {
    return null;
  }
  if (url.username !== '' || url.password !== '' || url.hash !== '') return null;
  // The path as written, before any decoding: an encoded slash is another path.
  if (url.pathname !== '/tradeoffer/new/') return null;
  const names = [...url.searchParams.keys()];
  if (names.length !== 2 || !names.includes('partner') || !names.includes('token')) return null;
  const partner = url.searchParams.get('partner') ?? '';
  const token = url.searchParams.get('token') ?? '';
  if (!PARTNER.test(partner) || !TOKEN.test(token)) return null;
  const partnerAccountId = Number(partner);
  if (partnerAccountId > MAX_ACCOUNT_ID) return null;
  return {
    url: `https://steamcommunity.com/tradeoffer/new/?partner=${partner}&token=${token}`,
    partnerAccountId,
    token,
  };
}

export const NOT_A_TRADE_LINK =
  'This sale’s trade link is not a Steam trade link, so it was not opened.';
