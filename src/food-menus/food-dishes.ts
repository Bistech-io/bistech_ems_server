/** Every dish that can be announced. The client draws a picture for each of these codes. */
export const FOOD_DISH_NAMES = {
  'plain-rice': 'সাদা ভাত',
  polao: 'পোলাও',
  khichuri: 'খিচুড়ি',
  'alu-vorta': 'আলু ভর্তা',
  'begun-vorta': 'বেগুন ভর্তা',
  'vorta-other': 'অন্যান্য ভর্তা',
  dal: 'ডাল',
  'alu-vaji': 'আলু ভাজি',
  'korola-vaji': 'করলা ভাজি',
  'begun-vaji': 'বেগুন ভাজি',
  'potol-vaji': 'পটল ভাজি',
  'dherosh-vaji': 'ঢেঁড়স ভাজি',
  'chinese-veg': 'চাইনিজ ভেজিটেবল',
  'shak-vaji': 'শাক ভাজি',
  'vaji-other': 'অন্যান্য ভাজি',
  'dim-vaji': 'ডিম ভাজি',
  'dim-vuna': 'ডিম ভুনা',
  'mach-vuna': 'মাছ ভুনা',
  'mach-vaji': 'মাছ ভাজি',
  'mach-torkari': 'মাছের তরকারি',
  'murgi-vuna': 'মুরগি ভুনা',
  'murgi-torkari': 'মুরগির তরকারি',
  'murgi-fry': 'মুরগি ফ্রাই',
  'goru-vuna': 'গরু ভুনা',
  'kala-vuna': 'কালা ভুনা',
  mezban: 'মেজবান',
  'goru-torkari': 'গরুর তরকারি',
  shosha: 'শসা',
  gajor: 'গাজর',
  lebu: 'লেবু',
  'salad-other': 'অন্যান্য সালাদ',
  water: 'পানি',
  'soft-drink': 'সফট ড্রিংক',
  coke: 'কোক',
  borhani: 'বোরহানি',
} as const;

export type FoodDishCode = keyof typeof FOOD_DISH_NAMES;

export const FOOD_DISH_CODES = Object.keys(FOOD_DISH_NAMES) as [FoodDishCode, ...FoodDishCode[]];

/** These need a typed name, because the code alone does not say what is served. */
export const OTHER_DISH_CODES: ReadonlySet<string> = new Set<FoodDishCode>([
  'vorta-other',
  'vaji-other',
  'salad-other',
]);

export function getFoodDishName(item: { dish: string; customName: string | null }): string {
  return item.customName ?? FOOD_DISH_NAMES[item.dish as FoodDishCode] ?? item.dish;
}
