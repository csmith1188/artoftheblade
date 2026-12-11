-- Register Art of the Blade Special Ring items in Formbar's item_registry.
-- Run manually against the Formbar production (or local) SQLite database.
-- Then copy the returned id map into Art of the Blade's .env as:
--
--   FORMBAR_SPECIAL_ITEM_IDS={"striker-red":1,"striker-green":2,...}
--
-- Names must match special part formbarName values exactly.

INSERT INTO item_registry (name, description, stack_size, image_url)
SELECT 'Red Striker Ring', 'Special Ring: sparks opposite spin on hit.', 0, NULL
WHERE NOT EXISTS (SELECT 1 FROM item_registry WHERE name = 'Red Striker Ring');

INSERT INTO item_registry (name, description, stack_size, image_url)
SELECT 'Green Striker Ring', 'Special Ring: sparks opposite spin on hit.', 0, NULL
WHERE NOT EXISTS (SELECT 1 FROM item_registry WHERE name = 'Green Striker Ring');

INSERT INTO item_registry (name, description, stack_size, image_url)
SELECT 'Blue Striker Ring', 'Special Ring: sparks opposite spin on hit.', 0, NULL
WHERE NOT EXISTS (SELECT 1 FROM item_registry WHERE name = 'Blue Striker Ring');

INSERT INTO item_registry (name, description, stack_size, image_url)
SELECT 'Yellow Striker Ring', 'Special Ring: sparks opposite spin on hit.', 0, NULL
WHERE NOT EXISTS (SELECT 1 FROM item_registry WHERE name = 'Yellow Striker Ring');

INSERT INTO item_registry (name, description, stack_size, image_url)
SELECT 'Pink Striker Ring', 'Special Ring: sparks opposite spin on hit.', 0, NULL
WHERE NOT EXISTS (SELECT 1 FROM item_registry WHERE name = 'Pink Striker Ring');

INSERT INTO item_registry (name, description, stack_size, image_url)
SELECT 'Purple Striker Ring', 'Special Ring: sparks opposite spin on hit.', 0, NULL
WHERE NOT EXISTS (SELECT 1 FROM item_registry WHERE name = 'Purple Striker Ring');

INSERT INTO item_registry (name, description, stack_size, image_url)
SELECT 'Red Tail', 'Special Ring: colored motion trail.', 0, NULL
WHERE NOT EXISTS (SELECT 1 FROM item_registry WHERE name = 'Red Tail');

INSERT INTO item_registry (name, description, stack_size, image_url)
SELECT 'Green Tail', 'Special Ring: colored motion trail.', 0, NULL
WHERE NOT EXISTS (SELECT 1 FROM item_registry WHERE name = 'Green Tail');

INSERT INTO item_registry (name, description, stack_size, image_url)
SELECT 'Blue Tail', 'Special Ring: colored motion trail.', 0, NULL
WHERE NOT EXISTS (SELECT 1 FROM item_registry WHERE name = 'Blue Tail');

INSERT INTO item_registry (name, description, stack_size, image_url)
SELECT 'Yellow Tail', 'Special Ring: colored motion trail.', 0, NULL
WHERE NOT EXISTS (SELECT 1 FROM item_registry WHERE name = 'Yellow Tail');

INSERT INTO item_registry (name, description, stack_size, image_url)
SELECT 'Pink Tail', 'Special Ring: colored motion trail.', 0, NULL
WHERE NOT EXISTS (SELECT 1 FROM item_registry WHERE name = 'Pink Tail');

INSERT INTO item_registry (name, description, stack_size, image_url)
SELECT 'Purple Tail', 'Special Ring: colored motion trail.', 0, NULL
WHERE NOT EXISTS (SELECT 1 FROM item_registry WHERE name = 'Purple Tail');

INSERT INTO item_registry (name, description, stack_size, image_url)
SELECT 'Phantom Red', 'Special Ring: fading ghost copies instead of a trail.', 0, NULL
WHERE NOT EXISTS (SELECT 1 FROM item_registry WHERE name = 'Phantom Red');

INSERT INTO item_registry (name, description, stack_size, image_url)
SELECT 'Phantom Green', 'Special Ring: fading ghost copies instead of a trail.', 0, NULL
WHERE NOT EXISTS (SELECT 1 FROM item_registry WHERE name = 'Phantom Green');

INSERT INTO item_registry (name, description, stack_size, image_url)
SELECT 'Phantom Blue', 'Special Ring: fading ghost copies instead of a trail.', 0, NULL
WHERE NOT EXISTS (SELECT 1 FROM item_registry WHERE name = 'Phantom Blue');

INSERT INTO item_registry (name, description, stack_size, image_url)
SELECT 'Phantom Yellow', 'Special Ring: fading ghost copies instead of a trail.', 0, NULL
WHERE NOT EXISTS (SELECT 1 FROM item_registry WHERE name = 'Phantom Yellow');

INSERT INTO item_registry (name, description, stack_size, image_url)
SELECT 'Phantom Pink', 'Special Ring: fading ghost copies instead of a trail.', 0, NULL
WHERE NOT EXISTS (SELECT 1 FROM item_registry WHERE name = 'Phantom Pink');

INSERT INTO item_registry (name, description, stack_size, image_url)
SELECT 'Phantom Purple', 'Special Ring: fading ghost copies instead of a trail.', 0, NULL
WHERE NOT EXISTS (SELECT 1 FROM item_registry WHERE name = 'Phantom Purple');

-- Copy these ids into FORMBAR_SPECIAL_ITEM_IDS (keys are plugin ids).
SELECT
  CASE name
    WHEN 'Red Striker Ring' THEN 'striker-red'
    WHEN 'Green Striker Ring' THEN 'striker-green'
    WHEN 'Blue Striker Ring' THEN 'striker-blue'
    WHEN 'Yellow Striker Ring' THEN 'striker-yellow'
    WHEN 'Pink Striker Ring' THEN 'striker-pink'
    WHEN 'Purple Striker Ring' THEN 'striker-purple'
    WHEN 'Red Tail' THEN 'tail-red'
    WHEN 'Green Tail' THEN 'tail-green'
    WHEN 'Blue Tail' THEN 'tail-blue'
    WHEN 'Yellow Tail' THEN 'tail-yellow'
    WHEN 'Pink Tail' THEN 'tail-pink'
    WHEN 'Purple Tail' THEN 'tail-purple'
    WHEN 'Phantom Red' THEN 'phantom-red'
    WHEN 'Phantom Green' THEN 'phantom-green'
    WHEN 'Phantom Blue' THEN 'phantom-blue'
    WHEN 'Phantom Yellow' THEN 'phantom-yellow'
    WHEN 'Phantom Pink' THEN 'phantom-pink'
    WHEN 'Phantom Purple' THEN 'phantom-purple'
  END AS special_id,
  id AS formbar_item_id,
  name
FROM item_registry
WHERE name IN (
  'Red Striker Ring', 'Green Striker Ring', 'Blue Striker Ring',
  'Yellow Striker Ring', 'Pink Striker Ring', 'Purple Striker Ring',
  'Red Tail', 'Green Tail', 'Blue Tail',
  'Yellow Tail', 'Pink Tail', 'Purple Tail',
  'Phantom Red', 'Phantom Green', 'Phantom Blue',
  'Phantom Yellow', 'Phantom Pink', 'Phantom Purple'
)
ORDER BY special_id;
