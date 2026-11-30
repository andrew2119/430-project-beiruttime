/** The short code a customer and a business use to find the same request. It names no person. */
export const requestReference = (id: string) => id.replaceAll('-', '').slice(0, 8).toUpperCase();
