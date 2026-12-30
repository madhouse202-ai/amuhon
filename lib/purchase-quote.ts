import { CURRENT_ORDER_PRICE_VERSION, quoteOrderPrice } from "./order-pricing.ts";
import { isSubmissionPageCount } from "./production.ts";

export type Edition = {id:string;digest:string;pages:number};
export type PurchaseQuote = Edition & {amount:number;version:string};
export const QUOTE_KEY = "amuhon-confirmed-quote";
export const RECHECK = "ページ数または価格が変わった可能性があります。仕上がりと価格をもう一度ご確認ください。";

export function verifiedQuote(current: Edition, state: {
  digest?:string; status?:string; filesVerified?:boolean; priceConsistent?:boolean;
  pageCount?:number|null; quotedAmountYen?:number|null; amountYen?:number|null;
  currency?:string; pricingVersion?:string; review?:boolean; deliveryConfirmed?:boolean;
}): PurchaseQuote {
  const expected = quoteOrderPrice(current.pages);
  if (!current.digest || state.digest !== current.digest || state.review !== false ||
      !(state.deliveryConfirmed === false ? state.status === "draft" :
        state.deliveryConfirmed === true && ["preparing","ready_for_payment"].includes(state.status ?? "")) ||
      state.filesVerified !== true || state.priceConsistent !== true || !isSubmissionPageCount(current.pages) ||
      state.pageCount !== current.pages || state.pricingVersion !== CURRENT_ORDER_PRICE_VERSION ||
      !expected || state.currency !== expected.currency || state.quotedAmountYen !== expected.amountYen ||
      (state.amountYen != null && state.amountYen !== state.quotedAmountYen)) throw Error(RECHECK);
  return {id:current.id,digest:current.digest,pages:state.pageCount,amount:state.quotedAmountYen,version:state.pricingVersion};
}

export function sameQuote(previous: PurchaseQuote | null, next: PurchaseQuote) {
  return previous?.id === next.id && previous.digest === next.digest && previous.pages === next.pages &&
    previous.amount === next.amount && previous.version === next.version;
}
