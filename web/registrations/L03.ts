import en from "../features/listing-editor/en.json";
import ar from "../features/listing-editor/ar.json";
import "../features/listing-editor/styles.css";
const sellers = ["buyer", "private_seller", "dealer", "brand"] as const;
export default {
  lane: "L03",
  namespace: "listing-editor",
  routes: [
    { path: "/seller/listings", roles: [...sellers], area: "seller" },
    { path: "/seller/listings/:id", roles: [...sellers], area: "seller" },
    { path: "/seller/dashboard", roles: [...sellers], area: "seller" },
    { path: "/image-credits", roles: ["public"], area: "storefront" },
  ],
  navigation: [
    {
      id: "seller-listings",
      href: "/seller/listings",
      label: { en: "My listings", ar: "إعلاناتي" },
      order: 30,
      area: "seller",
      roles: [...sellers],
    },
    {
      id: "seller-dashboard",
      href: "/seller/dashboard",
      label: { en: "Seller workspace", ar: "لوحة البائع" },
      order: 20,
      area: "seller",
      roles: [...sellers],
    },
    {
      id: "image-credits",
      href: "/image-credits",
      label: { en: "Image credits", ar: "حقوق الصور" },
      order: 90,
      area: "storefront",
      roles: ["public"],
    },
  ],
  dictionaries: { en, ar },
  gateway: [
    // Listing fee review consumes Pricing's owner-private versioned API.
    // Pricing, not this registration or the browser, validates quote authority.
    {
      service: "pricing",
      path: "/v1/quotes",
      methods: ["POST"],
      roles: [...sellers],
    },
    {
      service: "catalog",
      path: "/v1/seller/listings",
      methods: ["GET", "POST"],
      roles: [...sellers],
    },
    {
      service: "catalog",
      path: "/v1/seller/listings/:id",
      methods: ["GET", "PUT"],
      roles: [...sellers],
    },
    {
      service: "catalog",
      path: "/v1/demo-runs/:run/watches",
      methods: ["POST"],
      roles: [...sellers],
    },
    {
      service: "catalog",
      path: "/v1/seller/listings/:id/publish",
      methods: ["POST"],
      roles: [...sellers],
    },
    {
      service: "catalog",
      path: "/v1/seller/listings/:id/media",
      methods: ["GET", "POST"],
      roles: [...sellers],
      maxBodyBytes: 8500000,
    },
    {
      service: "catalog",
      path: "/v1/seller/listings/:id/media/:asset",
      methods: ["GET", "DELETE"],
      roles: [...sellers],
      maxResponseBytes: 8500000,
    },
    {
      service: "catalog",
      path: "/v1/seller/listings/:id/gallery",
      methods: ["PUT"],
      roles: [...sellers],
    },
    {
      service: "catalog",
      path: "/v1/listings/:id/report-subject",
      methods: ["GET"],
      roles: [...sellers, "operator"],
    },
    {
      service: "catalog",
      path: "/v1/listings/:id/publication",
      methods: ["GET"],
      roles: ["public"],
    },
    {
      service: "catalog",
      path: "/v1/listings/:id/photos/:asset/:variant",
      methods: ["GET"],
      roles: ["public"],
      maxResponseBytes: 8500000,
    },
    {
      service: "catalog",
      path: "/v1/listings/:id/photo-credits",
      methods: ["GET"],
      roles: ["public"],
    },
    {
      service: "catalog",
      path: "/v1/buyer/owned-watch-titles",
      methods: ["GET"],
      roles: ["buyer"],
    },
    {
      service: "catalog",
      path: "/v1/operator/possession-listings",
      methods: ["GET"],
      roles: ["operator"],
    },
    {
      service: "communications",
      path: "/v1/seller/workspace",
      methods: ["GET"],
      roles: [...sellers],
    },
  ],
  slots: [],
} satisfies import("../registry-types").Registration;
