export type ServiceKind = "lpg" | "oil" | "egr";
export type ServiceSelection = {kind:ServiceKind;id:number;discountPercent?:number};
export type CatalogItem = {kind:ServiceKind;id:number;name:string;price:number;active:boolean};
export type ServiceLine = {serviceKind:ServiceKind;catalogId:number|null;legacyProductId:number|null;nameSnapshot:string;priceSnapshot:number;listPriceSnapshot:number;discountPercent:number};
export function quoteBookingServices(selection:unknown,catalog:CatalogItem[],advance?:number):{lines:ServiceLine[];totalPrice:number;advance:number;balance:number;grossPrice:number;discountAmount:number};
export function validateServiceDetails(kind:ServiceKind,input:unknown):Record<string,unknown>;
