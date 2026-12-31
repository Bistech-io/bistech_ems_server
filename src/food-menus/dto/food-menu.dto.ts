import { z } from 'zod';
import { FOOD_DISH_CODES, OTHER_DISH_CODES } from '../food-dishes.js';

export const MAX_MENU_ITEMS = 12;
export const MAX_CUSTOM_NAME_LENGTH = 40;

const foodMenuItemSchema = z
  .object({
    dish: z.enum(FOOD_DISH_CODES, { message: 'Unknown dish' }),
    customName: z
      .string()
      .trim()
      .max(MAX_CUSTOM_NAME_LENGTH, `Name cannot exceed ${MAX_CUSTOM_NAME_LENGTH} characters`)
      .nullable()
      .optional()
      .transform((name) => name || null),
    isMain: z.boolean().default(false),
  })
  .strict();

const foodMenuItemsSchema = z
  .array(foodMenuItemSchema)
  .min(1, 'Choose at least one dish')
  .max(MAX_MENU_ITEMS, `A menu can have at most ${MAX_MENU_ITEMS} dishes`)
  .superRefine((items, ctx) => {
    const seen = new Set<string>();
    let hasMain = false;

    items.forEach((item, index) => {
      const isOther = OTHER_DISH_CODES.has(item.dish);
      if (isOther !== Boolean(item.customName)) {
        ctx.addIssue({
          code: 'custom',
          path: [index, 'customName'],
          message: isOther
            ? 'Type the name of this dish'
            : 'Only an "other" dish can have a typed name',
        });
      }

      const key = `${item.dish}:${item.customName ?? ''}`;
      if (seen.has(key)) {
        ctx.addIssue({
          code: 'custom',
          path: [index, 'dish'],
          message: 'This dish is already on the menu',
        });
      }
      seen.add(key);

      if (item.isMain && hasMain) {
        ctx.addIssue({
          code: 'custom',
          path: [index, 'isMain'],
          message: 'Only one dish can be the main dish',
        });
      }
      hasMain ||= item.isMain;
    });
  });

export const createFoodMenuSchema = z
  .object({
    servingDate: z.iso.date('Serving date must be a valid date (YYYY-MM-DD)'),
    items: foodMenuItemsSchema,
  })
  .strict();

export const updateFoodMenuSchema = z.object({ items: foodMenuItemsSchema }).strict();

export type CreateFoodMenuDto = z.infer<typeof createFoodMenuSchema>;
export type UpdateFoodMenuDto = z.infer<typeof updateFoodMenuSchema>;
