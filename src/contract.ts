/**
 * The shapes the extension exchanges with Floatline's API, copied from the site's own contracts
 * so that this package stands on its own (a seller can read everything it sends and receives
 * here). Each schema keeps only the fields the extension uses, with exactly the site's rules;
 * unknown fields are dropped when parsing. A test in Floatline's own
 * repository fails when a copy drifts from the original.
 */
import { z } from 'zod';

const at = z.iso.datetime({ offset: true });
const steamNumber = z.string().regex(/^[1-9][0-9]{0,19}$/, { error: 'must be a Steam number' });
const imageUrlSchema = z.url({ protocol: /^https$/ });

export const moneySchema = z.object({
  amount: z.string().regex(/^-?\d+$/),
  currency: z.enum(['USD', 'UZS']),
});
export type Money = z.infer<typeof moneySchema>;

export const wearSchema = z.enum(['FN', 'MW', 'FT', 'WW', 'BS']);
export type Wear = z.infer<typeof wearSchema>;

export const raritySchema = z.enum([
  'consumer',
  'industrial',
  'milspec',
  'restricted',
  'classified',
  'covert',
  'extraordinary',
]);
export type Rarity = z.infer<typeof raritySchema>;

export const offerConfirmationSchema = z.enum(['mobile', 'email', 'none']);
export type OfferConfirmation = z.infer<typeof offerConfirmationSchema>;

export const saleReferenceSchema = z.string().regex(/^FL-[2-9A-HJKMNP-Z]{6}$/);

export const extensionPairingCodeSchema = z
  .string()
  .regex(/^[2-9A-HJKMNP-Z]{8}$/, { error: 'must be the eight-character code the site showed' });

export const extensionTokenSchema = z.string().regex(/^flxe_[A-Za-z0-9_-]{43}$/);

export const sellerStepSchema = z.enum(['tradeLink', 'steamGuard', 'extension']);
export type SellerStep = z.infer<typeof sellerStepSchema>;

export const sellerReadinessSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('ready') }),
  z.object({ state: z.literal('steps_left'), steps: z.array(sellerStepSchema).min(1) }),
]);
export type SellerReadiness = z.infer<typeof sellerReadinessSchema>;

export const sellerSaleStateSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('to_send'), sendBy: at, buyerTradeUrl: z.url() }),
  z.object({
    state: z.literal('sent'),
    tradeOfferId: steamNumber,
    reportedAt: at,
    acceptBy: at,
    confirmation: offerConfirmationSchema.nullable(),
  }),
  z.object({
    state: z.literal('cancel_offer'),
    tradeOfferId: steamNumber,
    offerEndsAt: at,
    checkFrom: at.nullable(),
  }),
  z.object({ state: z.literal('in_protection'), earliestAt: at }),
  z.object({ state: z.literal('delivered'), earliestAt: at }),
  z.object({ state: z.literal('paid'), paidAt: at }),
  z.object({
    state: z.literal('cancelled'),
    reason: z.enum(['seller_did_not_send', 'buyer_did_not_accept', 'buyer_declined', 'by_us']),
  }),
  z.object({ state: z.literal('reversed'), reversedAt: at }),
  z.object({ state: z.literal('with_us') }),
]);
export type SellerSaleState = z.infer<typeof sellerSaleStateSchema>;

/**
 * What the seller's extension last saw of a sale's trade on Steam, as Floatline kept it: a claim
 * from the seller's own browser, shown, never deciding money. Null when nothing was seen.
 */
export const saleFollowedSchema = z.object({
  seenAt: at,
  trade: z
    .discriminatedUnion('state', [
      z.object({ state: z.literal('confirm_in_app'), tradeOfferId: steamNumber }),
      z.object({ state: z.literal('waiting_for_buyer'), tradeOfferId: steamNumber }),
      z.object({
        state: z.literal('accepted'),
        tradeOfferId: steamNumber.nullable(),
        tradeId: steamNumber.nullable(),
        acceptedAt: at.nullable(),
      }),
      z.object({
        state: z.literal('offer_ended'),
        tradeOfferId: steamNumber,
        how: z.enum([
          'countered',
          'expired',
          'cancelled',
          'declined',
          'items_gone',
          'cancelled_in_app',
          'invalid',
        ]),
        by: z.enum(['buyer', 'seller', 'steam']),
        endedAt: at.nullable(),
      }),
      z.object({
        state: z.literal('held_by_steam'),
        tradeOfferId: steamNumber.nullable(),
        tradeId: steamNumber.nullable(),
        until: at.nullable(),
      }),
      z.object({
        state: z.literal('undone'),
        tradeId: steamNumber,
        undoneAt: at.nullable(),
      }),
    ])
    .nullable(),
  notTheOffer: z
    .object({
      tradeOfferId: steamNumber,
      why: z.enum([
        'gives_more_than_the_copy',
        'asks_for_items',
        'not_from_tradable_inventory',
        'another_offer_is_the_sales',
        'not_taking_an_offer',
      ]),
    })
    .nullable(),
});
export type SaleFollowed = z.infer<typeof saleFollowedSchema>;

/** The part of a catalog item the extension draws. */
export const catalogItemSchema = z.object({
  name: z.string().min(1),
  rarity: raritySchema.nullable(),
  imageUrl: imageUrlSchema,
});

export const sellerSaleSchema = z.object({
  orderId: z.uuid(),
  reference: saleReferenceSchema,
  assetId: steamNumber,
  item: catalogItemSchema,
  marketHashName: z.string().min(1).max(256),
  float: z.number().min(0).max(1).nullable(),
  wear: wearSchema.nullable(),
  paintSeed: z.number().int().nullable(),
  statTrak: z.boolean(),
  souvenir: z.boolean(),
  price: moneySchema,
  fee: moneySchema,
  /** The sale's own rate. Absent from an earlier API. */
  feeBasisPoints: z.number().int().nonnegative().optional(),
  payout: moneySchema,
  placedAt: at,
  state: sellerSaleStateSchema,
  /** Whether it is paid by Steam's own end of the protection. Absent from an earlier API. */
  followedOnSteam: z.boolean().optional(),
  /** What the extension last saw of the trade; null or absent when nothing. */
  followed: saleFollowedSchema.nullable().optional(),
});
export type SellerSale = z.infer<typeof sellerSaleSchema>;

/** The header every request says the extension's own version in. */
export const EXTENSION_VERSION_HEADER = 'floatline-extension-version';

export const extensionPairBodySchema = z.object({
  code: extensionPairingCodeSchema,
  browser: z.string().trim().min(1).max(64),
  /** The SteamID Steam is signed in as in this browser, if it says one: compared, and not kept. */
  steamId: steamNumber.optional(),
});
export type ExtensionPairBody = z.infer<typeof extensionPairBodySchema>;

export const extensionPairResponseSchema = z.object({
  tokenId: z.uuid(),
  token: extensionTokenSchema,
});
export type ExtensionPairResponse = z.infer<typeof extensionPairResponseSchema>;

/** `POST API_PATHS.extensionDisconnect`: the presenting token ended now, or found ended. */
export const revokedExtensionTokenResponseSchema = z.object({
  tokenId: z.uuid(),
  outcome: z.enum(['revoked', 'unchanged']),
});
export type RevokedExtensionTokenResponse = z.infer<typeof revokedExtensionTokenResponseSchema>;

export const extensionSaleToSendSchema = z.object({
  orderId: z.uuid(),
  sendBy: at,
  buyerTradeUrl: z.url(),
  partnerAccountId: z.number().int().positive().max(4_294_967_295),
  assetIds: z.array(steamNumber).length(1),
  sale: sellerSaleSchema,
});
export type ExtensionSaleToSend = z.infer<typeof extensionSaleToSendSchema>;

export const extensionSalesToSendResponseSchema = z.object({
  sales: z.array(extensionSaleToSendSchema).max(100),
});
export type ExtensionSalesToSendResponse = z.infer<typeof extensionSalesToSendResponseSchema>;

export const reportOfferBodySchema = z.object({
  tradeOfferId: steamNumber,
  partnerAccountId: z.number().int().positive().max(4_294_967_295),
  assetIds: z.array(steamNumber).min(1).max(50),
  confirmation: offerConfirmationSchema.optional(),
});
export type ReportOfferBody = z.infer<typeof reportOfferBodySchema>;

export const reportOfferResponseSchema = z.object({
  orderId: z.uuid(),
  outcome: z.enum(['reported', 'replayed']),
});
export type ReportOfferResponse = z.infer<typeof reportOfferResponseSchema>;

/** Whether Floatline can see the seller's sales on Steam now, and so whether it asks for a token. */
export const steamSightSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('not_needed') }),
  z.object({ state: z.literal('waiting'), since: at, hidden: z.boolean() }),
  z.object({ state: z.literal('read'), until: at }),
  z.object({ state: z.literal('ended'), since: at, hidden: z.boolean() }),
  z.object({ state: z.literal('refused'), since: at, hidden: z.boolean() }),
  z.object({ state: z.literal('other_account'), since: at, hidden: z.boolean() }),
]);
export type SteamSight = z.infer<typeof steamSightSchema>;

/** `PUT API_PATHS.extensionSteamSignIn`: who Steam here is, with the day token of the seller's sign-in. */
export const extensionSteamSignInBodySchema = z.discriminatedUnion('account', [
  z.object({
    account: z.literal('seller'),
    token: z
      .string()
      .max(4_096)
      .regex(/^[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/, {
        error: 'must be a token of Steam’s',
      }),
  }),
  z.object({ account: z.literal('somebody_else') }),
]);
export type ExtensionSteamSignInBody = z.infer<typeof extensionSteamSignInBodySchema>;

export const extensionSteamSignInResponseSchema = z.object({ steam: steamSightSchema });
export type ExtensionSteamSignInResponse = z.infer<typeof extensionSteamSignInResponseSchema>;

export const extensionPopupResponseSchema = z.object({
  seller: z.object({
    steamId: steamNumber,
    displayName: z.string().min(1).nullable(),
    avatarUrl: z.url({ protocol: /^https$/ }).nullable(),
    readiness: sellerReadinessSchema,
  }),
  available: moneySchema,
  pending: moneySchema,
  paid: moneySchema,
  sales: z.array(sellerSaleSchema).max(100),
  liveListings: z.number().int().nonnegative().nullable().default(null),
  paidLately: z.array(sellerSaleSchema).max(100).default([]),
  steam: steamSightSchema.nullable().default(null),
});
export type ExtensionPopupResponse = z.infer<typeof extensionPopupResponseSchema>;

export const extensionCopyHereSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('listed'), listingId: z.uuid(), price: moneySchema }),
  z.object({ state: z.literal('held'), listingId: z.uuid(), orderId: z.uuid() }),
  z.object({ state: z.literal('not_listed') }),
]);
export type ExtensionCopyHere = z.infer<typeof extensionCopyHereSchema>;

export const extensionInventoryCopySchema = z.object({
  assetId: steamNumber,
  marketHashName: z.string().min(1).max(256),
  float: z.number().min(0).max(1).nullable(),
  here: extensionCopyHereSchema,
  lowestHere: moneySchema.nullable(),
  referenceLow: moneySchema.nullable(),
  suggested: moneySchema.nullable(),
});
export type ExtensionInventoryCopy = z.infer<typeof extensionInventoryCopySchema>;

export const extensionInventoryResponseSchema = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('read'),
    checkedAt: at,
    extent: z.enum(['whole', 'cut_short']),
    copies: z.array(extensionInventoryCopySchema),
  }),
  z.object({ state: z.literal('private'), checkedAt: at }),
  z.object({ state: z.literal('steam_unavailable'), checkedAt: at }),
  z.object({ state: z.literal('not_read') }),
]);
export type ExtensionInventoryResponse = z.infer<typeof extensionInventoryResponseSchema>;

/** What a followed sale waits for, as the API reads it. */
export const extensionFollowStepSchema = z.enum([
  'send',
  'confirm',
  'wait_for_buyer',
  'cancel_offer',
  'watch',
]);
export type ExtensionFollowStep = z.infer<typeof extensionFollowStepSchema>;

/** One sale the extension follows on Steam, with what it needs to recognise its offer and trade. */
export const extensionSaleToFollowSchema = z.object({
  orderId: z.uuid(),
  reference: saleReferenceSchema,
  step: extensionFollowStepSchema,
  copy: z.object({
    assetId: steamNumber,
    listedAssetId: steamNumber,
    marketHashName: z.string().min(1).max(256),
  }),
  buyer: z.object({
    steamId: steamNumber,
    partnerAccountId: z.number().int().positive().max(4_294_967_295),
  }),
  /** Only while the step is `send`; null otherwise. */
  buyerTradeUrl: z.url().nullable(),
  offer: z.object({ tradeOfferId: steamNumber }).nullable(),
  placedAt: at,
  sendBy: at.nullable(),
  acceptBy: at.nullable(),
  /**
   * True only for an order that ended with the price back and is followed just while its offer
   * could still be accepted: an open offer of it is a leftover to cancel. False for a live sale.
   */
  orderEnded: z.boolean().default(false),
});
export type ExtensionSaleToFollow = z.infer<typeof extensionSaleToFollowSchema>;

export const MAX_SALES_TO_FOLLOW = 100;
export const MAX_OBSERVED_OFFERS = 100;
export const MAX_OBSERVED_TRADES = 100;
const MAX_OBSERVED_ITEMS = 50;

export const extensionSalesToFollowResponseSchema = z.object({
  /** The SteamID of the token's owner: the extension acts on Steam only while it is signed in. */
  steamId: steamNumber,
  sales: z.array(extensionSaleToFollowSchema).max(MAX_SALES_TO_FOLLOW),
});
export type ExtensionSalesToFollowResponse = z.infer<typeof extensionSalesToFollowResponseSchema>;

/** Steam's app and context ids, as Steam sends them (a number or a string), kept as text. */
const steamSmallId = z
  .union([z.string().regex(/^(0|[1-9][0-9]{0,9})$/), z.number().int().min(0).max(4_294_967_295)])
  .transform((value) => String(value));
/** Unix seconds as Steam gives them; 0, Steam's "none", is read as null. */
const unixSeconds = z.number().int().min(0).max(8_589_934_591);
const optionalUnixSeconds = unixSeconds
  .nullable()
  .default(null)
  .transform((value) => (value === 0 ? null : value));

export const observedOfferItemSchema = z.object({
  appId: steamSmallId,
  contextId: steamSmallId,
  assetId: steamNumber,
});
export type ObservedOfferItem = z.output<typeof observedOfferItemSchema>;

export const observedTradeItemSchema = observedOfferItemSchema.extend({
  newAssetId: steamNumber.nullable().default(null),
  newContextId: steamSmallId.nullable().default(null),
});
export type ObservedTradeItem = z.output<typeof observedTradeItemSchema>;

/** One of the seller's sent offers; `state` is Steam's ETradeOfferState. */
export const observedOfferSchema = z.object({
  tradeOfferId: steamNumber,
  partnerAccountId: z.number().int().positive().max(4_294_967_295),
  state: z.number().int().min(0).max(255),
  itemsToGive: z.array(observedOfferItemSchema).max(MAX_OBSERVED_ITEMS),
  itemsToReceive: z.array(observedOfferItemSchema).max(MAX_OBSERVED_ITEMS),
  timeCreated: unixSeconds,
  timeUpdated: unixSeconds,
  expirationTime: optionalUnixSeconds,
  escrowEndDate: optionalUnixSeconds,
  confirmationMethod: z
    .union([z.literal(0), z.literal(1), z.literal(2)])
    .nullable()
    .default(null),
  tradeId: steamNumber.nullable().default(null),
});
export type ObservedOffer = z.output<typeof observedOfferSchema>;

/** One trade of the seller's history; `status` is Steam's ETradeStatus (3 complete, 12 undone). */
export const observedTradeSchema = z.object({
  tradeId: steamNumber,
  partnerSteamId: steamNumber,
  status: z.number().int().min(0).max(255),
  timeInit: unixSeconds,
  timeSettlement: optionalUnixSeconds,
  timeEscrowEnd: optionalUnixSeconds,
  rollbackTradeId: steamNumber.nullable().default(null),
  given: z.array(observedTradeItemSchema).max(MAX_OBSERVED_ITEMS),
  received: z.array(observedTradeItemSchema).max(MAX_OBSERVED_ITEMS),
});
export type ObservedTrade = z.output<typeof observedTradeSchema>;

export const extensionObservationsBodySchema = z.object({
  steamId: steamNumber,
  offers: z.array(observedOfferSchema).max(MAX_OBSERVED_OFFERS),
  trades: z.array(observedTradeSchema).max(MAX_OBSERVED_TRADES),
});
export type ExtensionObservationsBody = z.output<typeof extensionObservationsBodySchema>;

export const extensionObservationsResponseSchema = z.object({
  kept: z.object({
    offers: z.number().int().min(0),
    trades: z.number().int().min(0),
  }),
});
export type ExtensionObservationsResponse = z.infer<typeof extensionObservationsResponseSchema>;

export const refusalResponseSchema = z.object({
  error: z.object({ code: z.string().min(1), message: z.string() }),
});

/** The API's paths, as the site's contracts name them. */
export const API_PATHS = {
  extensionPair: '/api/v1/extension/pair',
  extensionDisconnect: '/api/v1/extension/disconnect',
  extensionSalesToSend: '/api/v1/extension/sales/to-send',
  extensionSaleOffer: '/api/v1/extension/sales/:orderId/offer',
  extensionSaleOfferCancelled: '/api/v1/extension/sales/:orderId/offer/cancelled',
  extensionPopup: '/api/v1/extension/popup',
  extensionInventory: '/api/v1/extension/inventory',
  extensionSalesToFollow: '/api/v1/extension/sales/to-follow',
  extensionObservations: '/api/v1/extension/observations',
  extensionSteamSignIn: '/api/v1/extension/steam-sign-in',
} as const;

export function extensionSaleOfferPath(orderId: string): string {
  return API_PATHS.extensionSaleOffer.replace(':orderId', encodeURIComponent(orderId));
}

export function extensionSaleOfferCancelledPath(orderId: string): string {
  return API_PATHS.extensionSaleOfferCancelled.replace(':orderId', encodeURIComponent(orderId));
}
