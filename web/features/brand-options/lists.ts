import type { Component, Kind } from '@contracts/contracts-catalog/options';

// Part names, option groups and the empty-page steps, kept apart from the flat page dictionaries.
export type BrandOptionLists = { parts: Record<Component, string>; groups: Record<Kind, string>; emptySteps: readonly string[] };

export const LISTS: Record<'en' | 'ar', BrandOptionLists> = {
  en: {
    parts: {
      case: "Case",
      bezel: "Bezel",
      crystal: "Crystal",
      dial: "Dial",
      markers: "Indices",
      hands: "Hands",
      crown: "Crown",
      strap: "Strap",
      bracelet: "Bracelet",
      package: "Finishing",
    },
    groups: {
      material: "Material",
      color: "Color and finish",
      dial: "Dial design",
      sophistication: "Finishing package",
      engraving: "Engraving",
    },
    emptySteps: [
      "Choose a brand and a base watch.",
      "Pick a material and a color for each part, with the price change shown.",
      "Save your choices privately. Nothing is ordered until you agree to a quote from the brand.",
    ],
  },
  ar: {
    parts: {
      case: "العلبة",
      bezel: "الإطار",
      crystal: "الزجاج",
      dial: "الميناء",
      markers: "المؤشرات",
      hands: "العقارب",
      crown: "التاج",
      strap: "الحزام",
      bracelet: "السوار المعدني",
      package: "التشطيب",
    },
    groups: {
      material: "المادة",
      color: "اللون والتشطيب",
      dial: "تصميم الميناء",
      sophistication: "باقة التشطيب",
      engraving: "النقش",
    },
    emptySteps: [
      "اختر العلامة والساعة الأساسية.",
      "اختر مادة ولوناً لكل جزء مع ظهور فرق السعر.",
      "احفظ اختياراتك بشكل خاص. لا يطلب أي شيء قبل موافقتك على عرض سعر من العلامة.",
    ],
  },
};
