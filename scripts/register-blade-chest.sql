-- Register the Blade Chest item in Formbar's item_registry.
-- Run manually against the Formbar production (or local) SQLite database.
-- Copy the returned id into Art of the Blade's .env as FORMBAR_BLADE_CHEST_ITEM_ID.

INSERT INTO item_registry (name, description, stack_size, image_url)
SELECT 'Blade Chest', 'A chest containing collectible blades.', 0, NULL
WHERE NOT EXISTS (
  SELECT 1 FROM item_registry WHERE name = 'Blade Chest'
);

SELECT id AS formbar_blade_chest_item_id
FROM item_registry
WHERE name = 'Blade Chest';
