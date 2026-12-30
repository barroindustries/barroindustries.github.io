// functions/shop-items.js — what the website shop sells: names, sizes, spec choices and photos. (shop/items.js is a byte-identical
// copy for the page; tests/shop.test.mjs fails when the two differ. Edit this one, then: cp functions/shop-items.js shop/items.js)
//
// NO PRICE IS KEPT HERE OR IN ANY FILE THE SHOP LOADS. A code marked std is looked up on the Standard Price List
// (Firestore kc_config/list_prices) by the server when an inquiry is sent; a code with no price there goes to Sales.
// Codes and standard sizes are the builder's own standard models (qb/kc.min.js KC.listModels(); the test compares them).
// Cooking items name no measurements: the builder still marks those sizes as pending review.
// In specs, the FIRST choice is the standard one; any other choice sends the inquiry to a person.
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) root.SHOP = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';
  var M = ['grade', 'Material', ['SS304 (food grade)', 'SS316 (laboratory grade)']], BASE = ['base', 'Base', ['Open stand', 'Stand with bottom shelf']];
  var FAUCET = ['faucet', 'Faucet', ['Gooseneck', 'Pre-rinse spray']], UNDER = ['undershelf', 'Undershelf', ['Without', 'With']], POS = ['alignment', 'Sink position', ['Centre', 'Left', 'Right']];
  var cats = [['all', 'All'], ['tables', 'Tables'], ['sinks', 'Sinks'], ['hoods', 'Range hoods'], ['cooking', 'Cooking'], ['storage', 'Racks and storage'], ['project', 'Built to your kitchen']];
  var products = [
    { id: 'prep', std: true, specs: [M, ['layers', 'Undershelves', ['1', '2', 'None']], ['upper', 'Upper shelves', ['None', '1', '2']], ['splash', 'Backsplash', ['None', '150 mm']]], name: 'Preparation table', cat: 'tables', family: 'prep', img: 'prep', text: 'Work table with a solid undershelf.', feats: ['SS304 stainless steel', 'Undershelf', 'Adjustable bullet feet'], pick: 'Length',
      v: [['PS-PT-900', '900 mm', '900 × 600 × 850 mm'], ['PS-PT-1200', '1200 mm', '1200 × 600 × 850 mm'], ['PS-PT-1500', '1500 mm', '1500 × 600 × 850 mm'], ['PS-PT-1800', '1800 mm', '1800 × 600 × 850 mm']] },
    { id: 'hood', std: true, specs: [M, ['type', 'Type', ['Wall canopy', 'Island canopy', 'Slim, low profile']], ['filters', 'Grease filters', ['Baffle filters', 'None']], ['lighting', 'Lighting', ['With lamp and switch', 'Without']]], name: 'Range hood', cat: 'hoods', family: 'hood', img: 'hood', text: 'Rear-pitch hood that pulls smoke and grease back, away from the cook.', feats: ['SS304 stainless steel', 'Baffle filters', 'Lamp and oil cup'], pick: 'Length',
      v: [['VN-HD-1200', '1.2 m', '1200 × 900 × 500 mm'], ['VN-HD-1800', '1.8 m', '1800 × 900 × 500 mm'], ['VN-HD-2400', '2.4 m', '2400 × 900 × 500 mm'], ['VN-HD-3000', '3.0 m', '3000 × 900 × 500 mm']] },
    { id: 'stove', std: true, specs: [M, ['addons', 'Add-on', ['None', 'Griller', 'Griddle', 'Oven', 'Fryer']]], name: 'Gas stove', cat: 'cooking', family: 'stove', img: 'stove', text: 'Chef Mode stove.', feats: ['SS304 top, 150 mm backsplash', 'Pilot and ball valves'], pick: 'Burners',
      v: [['CK-LP-2', '2 burners, low pressure', '2 burners'], ['CK-LP-4', '4 burners, low pressure', '4 burners'], ['CK-LP-6', '6 burners, low pressure', '6 burners'], ['CK-HP-2', '2 burners, high pressure', '2 burners'], ['CK-HP-4', '4 burners, high pressure', '4 burners'], ['CK-HP-6', '6 burners, high pressure', '6 burners']] },
    { id: 'sink1', std: true, specs: [M, POS, FAUCET, UNDER], name: 'Single sink', cat: 'sinks', family: 'sink', img: 'sink1', text: 'Sink table with a deep bowl, faucet and strainer.', feats: ['SS304 stainless steel', '150 mm backsplash', 'Gooseneck faucet included'], pick: 'Type',
      v: [['WS-SK1-600', '600 mm', '600 × 600 × 850 mm'], ['WS-SK1-1200', '1200 mm with drainboard', '1200 × 600 × 850 mm']] },
    { id: 'sink2', std: true, specs: [M, FAUCET, UNDER], name: 'Double sink', cat: 'sinks', family: 'sink', img: 'sink2', text: 'Two bowls for wash and rinse.', feats: ['SS304 stainless steel', '150 mm backsplash', 'Faucets included'], pick: 'Type',
      v: [['WS-SK2-1200', '1200 mm', '1200 × 650 × 850 mm'], ['WS-SK2-1800', '1800 mm with drainboard', '1800 × 650 × 850 mm']] },
    { id: 'sink3', std: true, specs: [M, FAUCET, UNDER], name: 'Triple sink', cat: 'sinks', family: 'sink', img: 'sink3', text: 'Wash, rinse and sanitize in one run.', feats: ['SS304 stainless steel', '150 mm backsplash', 'Faucets included'], pick: 'Size',
      v: [['WS-SK3-2300', '2300 mm', '2300 × 700 × 850 mm']] },
    { id: 'fryer', std: true, specs: [M, BASE], name: 'Deep fryer', cat: 'cooking', family: 'fryer', img: 'fryer', text: 'Gas fryer on its own stand, level with the cooking line.', feats: ['SS304 stainless steel', 'Baskets included'], pick: 'Vats',
      v: [['CK-FR-1', '1 vat', '1 vat'], ['CK-FR-2', '2 vats', '2 vats']] },
    { id: 'griddle', std: true, specs: [M, BASE], name: 'Griddle', cat: 'cooking', family: 'griddle', text: 'Flat plate with a grease trough and drawer.', feats: ['Steel cooking plate', 'Grease drawer'], pick: 'Width',
      v: [['CK-GD-600', '600 mm', '600 mm wide'], ['CK-GD-900', '900 mm', '900 mm wide']] },
    { id: 'rack', std: true, specs: [M, ['tiers', 'Shelves', ['4', '3', '5', '6']], ['wheels', 'Feet', ['Adjustable feet', 'Wheels']]], name: 'Storage rack', cat: 'storage', family: 'rack', img: 'rack', text: 'Four solid shelves for dry goods and cookware.', feats: ['Stainless steel', 'Four solid shelves', 'Adjustable feet'], pick: 'Width',
      v: [['PS-RK-900', '900 mm', '900 × 500 × 1800 mm, 4 shelves'], ['PS-RK-1200', '1200 mm', '1200 × 500 × 1800 mm, 4 shelves'], ['PS-RK-1500', '1500 mm', '1500 × 500 × 1800 mm, 4 shelves']] },
    { id: 'cabinet', std: true, specs: [M, ['doors', 'Doors', ['Swing', 'Sliding']], ['shelves', 'Shelves inside', ['1', '2', '3']]], name: 'Floor cabinet', cat: 'storage', family: 'cabinet', img: 'cabinet', text: 'Closed storage under a full worktop.', feats: ['SS304 stainless steel', 'Swing doors', 'Flat worktop'], pick: 'Width',
      v: [['PS-CB-900', '900 mm', '900 × 600 × 850 mm'], ['PS-CB-1200', '1200 mm', '1200 × 600 × 850 mm'], ['PS-CB-1500', '1500 mm', '1500 × 600 × 850 mm']] },
    { id: 'rice', std: true, name: 'Rice steamer', cat: 'cooking', family: 'rice', text: 'Gas steamer for volume cooking.', feats: ['Gas-fired', 'SS304 stainless steel', 'Trays included'], pick: 'Trays',
      v: [['CK-RS-6', '6 trays', '6 trays'], ['CK-RS-12', '12 trays', '12 trays']] },
    { id: 'pugon', std: true, name: 'Pugon pandesal oven', cat: 'cooking', family: 'pugon', text: 'Steel oven for pandesal and everyday bread.', feats: ['SS304 interior, insulated body', 'H-type burner', 'Counterweighted door'], pick: 'Decks',
      v: [['BK-PG-1', '1 deck, 4 trays', '4 trays of 40 × 60 cm'], ['BK-PG-2', '2 decks, 8 trays', '8 trays of 40 × 60 cm']] },
    { id: 'ovenstove', std: true, specs: [M, ['pressure', 'Burners', ['High pressure', 'Low pressure']]], name: 'Gas stove with oven', cat: 'cooking', family: 'stove', text: 'Chef Mode stove with an oven under the burners.', feats: ['SS304 top, 150 mm backsplash', 'Oven base'], pick: 'Burners',
      v: [['CK-ST-4-OV', '4 burners', '4 burners'], ['CK-ST-6-OV', '6 burners', '6 burners']] },
    { id: 'wok', std: true, specs: [M], name: 'Wok stove', cat: 'cooking', family: 'wok', text: 'High-heat wok station with a faucet over the back.', feats: ['SS304 stainless steel', 'Faucet included'], pick: 'Holes',
      v: [['CK-WK-1', '1 hole', '1 hole'], ['CK-WK-2', '2 holes', '2 holes'], ['CK-WK-3', '3 holes', '3 holes']] },
    { id: 'pot', std: true, specs: [M], name: 'Stock pot burner', cat: 'cooking', family: 'pot', text: 'Low burner for big pots, stocks and broths.', feats: ['SS304 stainless steel'], pick: 'Burners',
      v: [['CK-SP-1', '1 burner', '1 burner'], ['CK-SP-2', '2 burners', '2 burners']] },
    { id: 'combi', std: true, specs: [M], name: 'Combi stove', cat: 'cooking', family: 'combi', text: 'One 1.8 m cooking line in a single body.', feats: ['SS304 stainless steel', 'Oven base'], pick: 'Size', v: [['CK-CB-1800', '1800 mm', '1800 mm wide']] },
    { id: 'noodle', std: true, specs: [M], name: 'Noodle and pasta boiler', cat: 'cooking', family: 'noodle', text: 'Gas boiler for noodles and pasta, six baskets at a time.', feats: ['SS304 stainless steel'], pick: 'Baskets',
      v: [['CK-NB-6B', '6 baskets', 'With 6 baskets'], ['CK-NB-6', 'Without baskets', 'For 6 baskets, baskets not included']] },
    { id: 'dimsum', std: true, specs: [M], name: 'Dimsum steamer', cat: 'cooking', family: 'dimsum', text: 'Gas steamer for dimsum baskets.', feats: ['SS304 stainless steel'], pick: 'Boilers',
      v: [['CK-DS-1', '1 boiler', '1 boiler'], ['CK-DS-2', '2 boilers', '2 boilers']] },
    { id: 'salamander', std: true, specs: [M], name: 'Salamander', cat: 'cooking', family: 'salamander', text: 'Wall-mounted top heat for browning and melting.', feats: ['SS304 stainless steel', 'Wall mounted'], pick: 'Size', v: [['CK-SL', 'Standard', 'Wall mounted, standard size']] },
    { id: 'bain', std: true, specs: [M], name: 'Bain marie', cat: 'cooking', family: 'bain', text: 'Keeps cooked food hot for serving.', feats: ['SS304 stainless steel', '3 food pans'], pick: 'Pans', v: [['CK-BM-3', '3 pans', '3 pans']] },
    { id: 'hold', std: true, specs: [M], name: 'Hot holding cabinet', cat: 'cooking', family: 'hold', text: 'Holds plated or packed food at serving heat.', feats: ['SS304 stainless steel'], pick: 'Size', v: [['CK-HH', 'Standard', 'Standard size']] },
    { id: 'utilsink', std: true, specs: [M], name: 'Hand, bar and mop sinks', cat: 'sinks', family: 'sink', text: 'Small sinks for washing hands, the bar and the mop area.', feats: ['SS304 stainless steel', 'Faucet included'], pick: 'Type',
      v: [['WS-HS-400', 'Hand sink, wall mounted', '400 × 400 mm'], ['WS-BS-1200', 'Bar sink', '1200 × 500 × 850 mm'], ['WS-MS-600', 'Mop sink, floor', '600 × 450 × 300 mm']] },
    { id: 'wallrack', std: true, specs: [M], name: 'Wall rack', cat: 'storage', family: 'rack', text: 'Two solid shelves on the wall.', feats: ['SS304 stainless steel', 'Two solid shelves'], pick: 'Width', v: [['PS-RKW-1200', '1200 mm', '1200 × 300 mm, 2 shelves']] },
    { id: 'wallcab', std: true, specs: [M], name: 'Wall cabinet', cat: 'storage', family: 'cabinet', text: 'Closed storage above the counter.', feats: ['SS304 stainless steel', 'Hinged doors', 'One shelf inside'], pick: 'Width', v: [['PS-CBW-900', '900 mm', '900 × 350 × 600 mm'], ['PS-CBW-1200', '1200 mm', '1200 × 350 × 600 mm']] },
    { id: 'trolley', std: true, specs: [M], name: 'Trolley', cat: 'storage', family: 'trolley', text: 'Rolling carts for service, dishes, trays and luggage.', feats: ['Stainless steel', 'Rolling casters'], pick: 'Type',
      v: [['PS-TR-UT', 'Utility, 2 shelves', '900 × 500 × 900 mm'], ['PS-TR-FS', 'Food service, 3 shelves', '900 × 500 × 900 mm'], ['PS-TR-DC', 'Dish collection, 3 shelves', '900 × 500 × 900 mm'], ['PS-TR-TR', 'Tray rack', '500 × 650 × 1800 mm'], ['PS-TR-LG', 'Luggage', '1000 × 600 × 1800 mm']] },
    { id: 'dishrack', std: true, specs: [M], name: 'Tabletop dish rack', cat: 'storage', family: 'dishrack', text: 'Two-tier rack for drying and storing.', feats: ['Stainless steel', 'Two tiers'], pick: 'For',
      v: [['PS-DR-PL', 'Plates', '900 × 400 × 450 mm'], ['PS-DR-SC', 'Saucers', '900 × 400 × 450 mm'], ['PS-DR-CP', 'Cups and mugs', '900 × 400 × 450 mm'], ['PS-DR-BW', 'Bowls', '900 × 400 × 450 mm']] },
    { id: 'caddy', std: true, specs: [M], name: 'Spoon and fork caddy', cat: 'storage', family: 'caddy', text: 'Four compartments for cutlery.', feats: ['Stainless steel'], pick: 'Size', v: [['PS-CD-4', '4 compartments', '300 × 150 × 200 mm']] },
    { id: 'griller', std: false, specs: [M, BASE], name: 'Lava-rock griller', cat: 'cooking', family: 'griller', img: 'griller', text: 'Gas griller for meat and seafood.', feats: ['Stainless body', 'Lava rock bed', 'Drip tray'], pick: 'Size', v: [['CK-LR', 'Standard', 'Standard size']] },
    { id: 'lshape', name: 'L-shaped counter', cat: 'project', family: 'station', img: 'lshape', text: 'Corner counter made to your wall lengths.', feats: ['SS304 stainless steel', 'Made to your layout'], pick: 'Size', v: [['ST-L', 'Your size', 'Made to your layout']] },
    { id: 'air', name: 'Exhaust and fresh air', cat: 'project', family: 'exhaust', img: 'air', text: 'Ducting, blowers and fresh air, planned around your hood.', feats: ['Designed per kitchen', 'Installed by our team'], pick: 'Size', v: [['EX-SYS', 'Your kitchen', 'Designed per kitchen']] },
    { id: 'kitchen', name: 'Full kitchen', cat: 'project', family: 'full_kitchen', img: 'kitchen', text: 'Layout, equipment, gas line and exhaust from one team.', feats: ['Layout and build', 'Delivery and installation'], pick: 'Size', v: [['FK', 'Your kitchen', 'Planned with you']] }
  ];
  /** code -> { name, size, family, unit, standard, specs } — the shape instant-quote.js checks against. */
  function catalogue() {
    var out = {};
    products.forEach(function (p) { p.v.forEach(function (v) {
      out[v[0]] = { name: p.name + (p.v.length > 1 ? ', ' + v[1] : ''), size: v[2], family: p.family, unit: 'pc', standard: p.std === true, specs: (p.specs || []).map(function (s) { return { key: s[0], label: s[1], options: s[2] }; }) };
    }); });
    return out;
  }
  return { cats: cats, products: products, catalogue: catalogue };
});
