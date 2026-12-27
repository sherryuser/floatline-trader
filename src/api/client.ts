/**
 * The extension's one client of Floatline's API. Every request the extension makes goes through
 * here, from the background worker only. It sends the extension's own token; and of Steam's, in the one
 * request made for it (`steamSignIn`, from `background/steam/sight.ts` alone), the day token of the seller's
 * sign-in: no cookie, no session id, no password. Each request says the extension's version, so that
 * the seller's list of paired extensions on the site can show it.
 */
import type { z } from 'zod';
import {
  API_PATHS,
  EXTENSION_VERSION_HEADER,
  extensionInventoryResponseSchema,
  extensionPairResponseSchema,
  extensionPopupResponseSchema,
  extensionSaleOfferCancelledPath,
  extensionSaleOfferPath,
  extensionObservationsResponseSchema,
  extensionSalesToFollowResponseSchema,
  extensionSalesToSendResponseSchema,
  extensionSteamSignInResponseSchema,
  refusalResponseSchema,
  reportOfferResponseSchema,
  revokedExtensionTokenResponseSchema,
} from '../contract.ts';
import type {
  ExtensionInventoryResponse,
  ExtensionObservationsBody,
  ExtensionObservationsResponse,
  ExtensionPairBody,
  ExtensionPairResponse,
  ExtensionPopupResponse,
  ExtensionSalesToFollowResponse,
  ExtensionSalesToSendResponse,
  ExtensionSteamSignInBody,
  ExtensionSteamSignInResponse,
  ReportOfferBody,
  ReportOfferResponse,
  RevokedExtensionTokenResponse,
} from '../contract.ts';

/**
 * Why a request gave no answer: the API refused it (`code` is the API's own), it could not be
 * reached, or it answered something this version cannot read.
 */
export type ApiFailure =
  | {
      readonly kind: 'refused';
      readonly status: number;
      readonly code: string;
      readonly message: string;
      /** From a 429's `Retry-After`, in seconds; null when the API did not say. */
      readonly retryAfterSeconds: number | null;
    }
  | { readonly kind: 'unreachable' }
  | { readonly kind: 'unexpected'; readonly status: number };

export type ApiResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: ApiFailure };

export interface FloatlineApi {
  pair(body: ExtensionPairBody): Promise<ApiResult<ExtensionPairResponse>>;
  salesToSend(token: string): Promise<ApiResult<ExtensionSalesToSendResponse>>;
  reportOffer(
    token: string,
    orderId: string,
    body: ReportOfferBody,
  ): Promise<ApiResult<ReportOfferResponse>>;
  reportOfferCancelled(token: string, orderId: string): Promise<ApiResult<ReportOfferResponse>>;
  popup(token: string): Promise<ApiResult<ExtensionPopupResponse>>;
  inventory(token: string): Promise<ApiResult<ExtensionInventoryResponse>>;
  /** The seller's sales to follow on Steam, and the SteamID Floatline knows them by. */
  salesToFollow(token: string): Promise<ApiResult<ExtensionSalesToFollowResponse>>;
  /** What the extension saw on Steam of those sales' offers and trades, and nothing else. */
  reportObservations(
    token: string,
    body: ExtensionObservationsBody,
  ): Promise<ApiResult<ExtensionObservationsResponse>>;
  /** Who Steam in this browser is, with the seller's day token when it is them. */
  steamSignIn(
    token: string,
    body: ExtensionSteamSignInBody,
  ): Promise<ApiResult<ExtensionSteamSignInResponse>>;
  /** Ends the presenting token, and no other. */
  disconnect(token: string): Promise<ApiResult<RevokedExtensionTokenResponse>>;
}

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

/**
 * `version` is this extension's own, as its manifest has it, sent with every request; null sends
 * none (tests that do not look at it).
 */
export function createHttpApi(
  apiOrigin: string,
  fetchImpl: Fetch = fetch,
  version: string | null = null,
): FloatlineApi {
  async function call<S extends z.ZodType>(
    schema: S,
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    token: string | null,
    body?: unknown,
    /** What a 429 without a body means on this route. */
    limitCode = 'too_many_pairing_attempts',
  ): Promise<ApiResult<z.infer<S>>> {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (version !== null) headers[EXTENSION_VERSION_HEADER] = version;
    if (token !== null) headers.authorization = `Bearer ${token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    let response: Response;
    try {
      response = await fetchImpl(`${apiOrigin}${path}`, {
        method,
        headers,
        credentials: 'omit',
        // Floatline's API sends nobody on: what a request carries goes to it, or nowhere.
        redirect: 'error',
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      // A network failure is a fact about the network, not a bug: the caller shows it and retries.
      return { ok: false, failure: { kind: 'unreachable' } };
    }
    const json: unknown = await response.json().catch(() => undefined);
    if (response.ok) {
      const parsed = schema.safeParse(json);
      return parsed.success
        ? { ok: true, value: parsed.data }
        : { ok: false, failure: { kind: 'unexpected', status: response.status } };
    }
    const retryAfter = response.headers.get('retry-after');
    const retryAfterSeconds =
      retryAfter !== null && /^\d{1,6}$/.test(retryAfter.trim()) ? Number(retryAfter.trim()) : null;
    const refusal = refusalResponseSchema.safeParse(json);
    if (refusal.success) {
      return {
        ok: false,
        failure: {
          kind: 'refused',
          status: response.status,
          code: refusal.data.error.code,
          message: refusal.data.error.message,
          retryAfterSeconds,
        },
      };
    }
    if (response.status === 429) {
      return {
        ok: false,
        failure: {
          kind: 'refused',
          status: 429,
          code: limitCode,
          message: '',
          retryAfterSeconds,
        },
      };
    }
    return { ok: false, failure: { kind: 'unexpected', status: response.status } };
  }

  return {
    pair: (body) => call(extensionPairResponseSchema, 'POST', API_PATHS.extensionPair, null, body),
    salesToSend: (token) =>
      call(extensionSalesToSendResponseSchema, 'GET', API_PATHS.extensionSalesToSend, token),
    reportOffer: (token, orderId, body) =>
      call(reportOfferResponseSchema, 'POST', extensionSaleOfferPath(orderId), token, body),
    reportOfferCancelled: (token, orderId) =>
      call(reportOfferResponseSchema, 'POST', extensionSaleOfferCancelledPath(orderId), token),
    popup: (token) => call(extensionPopupResponseSchema, 'GET', API_PATHS.extensionPopup, token),
    inventory: (token) =>
      call(extensionInventoryResponseSchema, 'GET', API_PATHS.extensionInventory, token),
    salesToFollow: (token) =>
      call(extensionSalesToFollowResponseSchema, 'GET', API_PATHS.extensionSalesToFollow, token),
    reportObservations: (token, body) =>
      call(
        extensionObservationsResponseSchema,
        'POST',
        API_PATHS.extensionObservations,
        token,
        body,
        'too_many_observations',
      ),
    steamSignIn: (token, body) =>
      call(
        extensionSteamSignInResponseSchema,
        'PUT',
        API_PATHS.extensionSteamSignIn,
        token,
        body,
        'steam_token_too_soon',
      ),
    disconnect: (token) =>
      call(revokedExtensionTokenResponseSchema, 'POST', API_PATHS.extensionDisconnect, token),
  };
}
