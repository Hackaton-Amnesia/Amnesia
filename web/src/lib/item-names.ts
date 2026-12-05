/**
 * Human-friendly product and rayon names for M5 ids (fictitious, generic, no real brand).
 * Deterministic: the same id always gives the same name, unique within a rayon
 * (noun × variant × size covers more combinations than the largest M5 rayon, 823 items).
 * Always show the id next to the name: the data, forecasts and agents work on ids.
 */

export const DEPT_NAMES: Record<string, string> = {
  FOODS_1: 'Épicerie salée',
  FOODS_2: 'Produits frais',
  FOODS_3: 'Épicerie et boissons',
  HOBBIES_1: 'Loisirs créatifs et jouets',
  HOBBIES_2: 'Sport et plein air',
  HOUSEHOLD_1: 'Entretien et hygiène',
  HOUSEHOLD_2: 'Maison et cuisine',
};

type Vocab = { nouns: string[]; variants: string[]; sizes: string[] };

/** Fictitious brands (invented names, not real companies): simulated sales must never be attributed to a real brand. */
export const BRANDS: Record<string, string[]> = {
  FOODS_1: [
    "Terre d'Orge",
    'Bonne Récolte',
    'Maison Valmont',
    'Cap Soleil',
    'Les Prés Verts',
    'Grain de Sel',
  ],
  FOODS_2: [
    'Laiterie des Combes',
    'Fermes du Val',
    'Prairial',
    'Côte Fraîche',
    'Le Petit Pré',
    'Nordelle',
  ],
  FOODS_3: [
    'Café Rivage',
    'Biscuiterie Alba',
    'Source Clairval',
    'Matin Doré',
    'Verger Sauvage',
    'Pétillante',
  ],
  HOBBIES_1: ['Ludoria', 'Petit Atelier', 'Arc-en-Jeu', 'Bric à Rêves', 'Crayonne', 'Mille Pièces'],
  HOBBIES_2: ['Altivo', 'TrailNord', 'Vagabonde', 'Kinéa Sport', 'Cime & Rive', 'Foulée'],
  HOUSEHOLD_1: ['Clairéa', 'Douceline', 'PurAzur', 'Netéo', 'Hygiva', 'Fleur de Lin'],
  HOUSEHOLD_2: ['Maison Nova', 'Cuisinéa', 'Lumio', 'Atelier Ferro', 'Cocon & Co', 'Bois Clair'],
};

const VOCAB: Record<string, Vocab> = {
  FOODS_1: {
    nouns: [
      'Pâtes penne',
      'Spaghetti',
      'Riz basmati',
      'Riz long grain',
      'Lentilles vertes',
      'Pois chiches',
      'Haricots rouges',
      'Thon au naturel',
      'Sardines',
      'Maïs doux',
      'Sauce tomate',
      'Concentré de tomate',
      'Soupe de légumes',
      'Bouillon de volaille',
      'Couscous',
      'Quinoa',
      'Farine de blé',
      'Chapelure',
      'Huile de tournesol',
      "Huile d'olive",
      'Vinaigre de vin',
      'Moutarde',
      'Mayonnaise',
      'Ketchup',
      'Cornichons',
      'Olives vertes',
      'Chips nature',
      'Crackers salés',
      'Cacahuètes grillées',
      'Purée en flocons',
    ],
    variants: [
      'classique',
      'bio',
      'complet',
      'sans sel ajouté',
      'à l’ancienne',
      'premium',
      'format familial',
      'aux herbes',
      'épicé',
      'allégé',
    ],
    sizes: ['250 g', '500 g', '1 kg', '400 g'],
  },
  FOODS_2: {
    nouns: [
      'Lait demi-écrémé',
      'Lait entier',
      'Yaourt nature',
      'Yaourt aux fruits',
      'Fromage blanc',
      'Beurre doux',
      'Crème fraîche',
      'Œufs plein air',
      'Emmental râpé',
      'Mozzarella',
      'Jambon blanc',
      'Blanc de poulet',
      'Saumon fumé',
      'Salade composée',
      'Carottes râpées',
      'Pâte feuilletée',
      'Pizza fromage',
      'Quiche lorraine',
      'Légumes surgelés',
      'Frites surgelées',
      'Glace vanille',
      'Poisson pané',
      'Compote de pommes',
      'Jus d’orange frais',
      'Houmous',
      'Tofu nature',
      'Lardons fumés',
      'Steak haché',
      'Crème dessert chocolat',
      'Pain de mie',
    ],
    variants: [
      'classique',
      'bio',
      'allégé',
      'sans lactose',
      'fermier',
      'premium',
      'format familial',
      'à la coupe',
      'nature',
      'sans sucres ajoutés',
    ],
    sizes: ['x4', 'x6', '500 g', '1 L'],
  },
  FOODS_3: {
    nouns: [
      'Céréales au chocolat',
      'Muesli',
      'Flocons d’avoine',
      'Biscuits sablés',
      'Cookies',
      'Barres de céréales',
      'Pâte à tartiner',
      'Confiture de fraise',
      'Miel',
      'Sucre en poudre',
      'Café moulu',
      'Café en capsules',
      'Thé noir',
      'Infusion',
      'Chocolat noir',
      'Chocolat au lait',
      'Bonbons',
      'Eau minérale',
      'Eau gazeuse',
      'Soda cola',
      'Limonade',
      'Jus de pomme',
      'Jus multifruits',
      'Sirop de grenadine',
      'Boisson énergisante',
      'Lait de soja',
      'Compote en gourde',
      'Madeleines',
      'Pain d’épices',
      'Brioche tranchée',
    ],
    variants: [
      'classique',
      'bio',
      'sans sucres ajoutés',
      'premium',
      'format familial',
      'intense',
      'aux fruits rouges',
      'aux noisettes',
      'zéro',
      'équitable',
    ],
    sizes: ['250 g', '500 g', '1 L', '1,5 L'],
  },
  HOBBIES_1: {
    nouns: [
      'Kit de peinture',
      'Feutres',
      'Crayons de couleur',
      'Pâte à modeler',
      'Puzzle',
      'Jeu de société',
      'Jeu de cartes',
      'Peluche ours',
      'Voiture miniature',
      'Poupée',
      'Briques de construction',
      'Kit de perles',
      'Carnet de croquis',
      'Gommettes',
      'Ballons de baudruche',
      'Kit de couture',
      'Laine à tricoter',
      'Pinceaux',
      'Toile à peindre',
      'Kit de science',
      'Cerf-volant',
      'Bulles de savon',
      'Déguisement',
      'Masques de fête',
      'Livre de coloriage',
      'Craies de trottoir',
      'Figurines',
      'Train en bois',
      'Jeu de construction',
      'Album photo',
    ],
    variants: [
      'enfant',
      'junior',
      'expert',
      'découverte',
      'deluxe',
      'mini',
      'géant',
      'édition anniversaire',
      'voyage',
      'collection',
    ],
    sizes: ['', '3 ans +', '6 ans +', '8 ans +'],
  },
  HOBBIES_2: {
    nouns: [
      'Ballon de football',
      'Ballon de basket',
      'Raquette de tennis',
      'Balles de tennis',
      'Corde à sauter',
      'Haltères',
      'Tapis de yoga',
      'Gourde isotherme',
      'Sac de sport',
      'Lampe frontale',
      'Tente 2 places',
      'Sac de couchage',
      'Glacière',
      'Chaise pliante',
      'Lunettes de natation',
      'Bouée',
      'Frisbee',
      'Kit de pétanque',
      'Gants de vélo',
      'Casque de vélo',
      'Pompe à vélo',
      'Canne à pêche',
      'Thermos',
      'Réchaud de camping',
      'Hamac',
      'Jumelles',
      'Boussole',
      'Bâtons de marche',
      'Serviette microfibre',
      'Brassard de course',
    ],
    variants: [
      'initiation',
      'confort',
      'performance',
      'compact',
      'pliable',
      'tout-terrain',
      'ultra-léger',
      'enfant',
      'adulte',
      'pro',
    ],
    sizes: ['', 'taille S', 'taille M', 'taille L'],
  },
  HOUSEHOLD_1: {
    nouns: [
      'Liquide vaisselle',
      'Pastilles lave-vaisselle',
      'Lessive liquide',
      'Lessive en poudre',
      'Adoucissant',
      'Nettoyant multi-surfaces',
      'Nettoyant vitres',
      'Gel WC',
      'Javel',
      'Éponges',
      'Lingettes désinfectantes',
      'Sacs poubelle',
      'Papier toilette',
      'Essuie-tout',
      'Mouchoirs',
      'Savon liquide',
      'Gel douche',
      'Shampoing',
      'Après-shampoing',
      'Dentifrice',
      'Brosses à dents',
      'Déodorant',
      'Coton-tiges',
      'Rasoirs jetables',
      'Couches bébé',
      'Lingettes bébé',
      'Serviettes hygiéniques',
      'Désodorisant',
      'Anticalcaire',
      'Détachant',
    ],
    variants: [
      'citron',
      'fraîcheur marine',
      'peaux sensibles',
      'écologique',
      'concentré',
      'sans parfum',
      'lavande',
      'format éco',
      'antibactérien',
      'recharge',
    ],
    sizes: ['500 ml', '750 ml', '1 L', 'x12'],
  },
  HOUSEHOLD_2: {
    nouns: [
      'Poêle antiadhésive',
      'Casserole inox',
      'Faitout',
      'Set de couteaux',
      'Planche à découper',
      'Saladier',
      'Boîtes de conservation',
      'Film alimentaire',
      'Papier aluminium',
      'Verres à eau',
      'Mugs',
      'Assiettes plates',
      'Couverts',
      'Torchons',
      'Tablier',
      'Bougies parfumées',
      'Cadre photo',
      'Coussin',
      'Plaid',
      'Rideau occultant',
      'Ampoules LED',
      'Piles alcalines',
      'Rallonge électrique',
      'Multiprise',
      'Cintres',
      'Panier à linge',
      'Étendoir',
      'Balai',
      'Seau et serpillière',
      'Tapis de bain',
    ],
    variants: [
      'essentiel',
      'premium',
      'lot familial',
      'design',
      'compact',
      'grand format',
      'coloris gris',
      'coloris blanc',
      'bambou',
      'inox',
    ],
    sizes: ['', '20 cm', '28 cm', 'x4'],
  },
};

function parse(itemId: string): { dept: string; n: number } | null {
  const m = /^([A-Z]+_\d)_(\d+)$/.exec(itemId);
  return m ? { dept: m[1], n: Number(m[2]) } : null;
}

/** « Clairéa désodorisant écologique 500 ml » for HOUSEHOLD_1_118 (no id). Unknown ids are returned as is. */
export function itemName(itemId: string): string {
  const p = parse(itemId);
  const v = p && VOCAB[p.dept];
  if (!p || !v) return itemId;
  const k = p.n - 1;
  const noun = v.nouns[k % v.nouns.length];
  const variant = v.variants[Math.floor(k / v.nouns.length) % v.variants.length];
  const size = v.sizes[Math.floor(k / (v.nouns.length * v.variants.length)) % v.sizes.length];
  const brands = BRANDS[p.dept] ?? [];
  const brand = brands.length
    ? brands[(k * 7 + Math.floor(k / brands.length)) % brands.length]
    : '';
  return [
    brand,
    noun.toLowerCase().startsWith(brand.toLowerCase())
      ? ''
      : noun.charAt(0).toLowerCase() + noun.slice(1),
    variant,
    size,
  ]
    .filter(Boolean)
    .join(' ');
}

/** « Liquide vaisselle citron 750 ml (HOUSEHOLD_1_118) ». */
/** Short form for tight spots: the product noun without brand, variant or size (« Désodorisant »). */
export function itemShortName(itemId: string): string {
  const p = parse(itemId);
  const v = p && VOCAB[p.dept];
  if (!p || !v) return itemId;
  return v.nouns[(p.n - 1) % v.nouns.length];
}

export function itemLabel(itemId: string): string {
  const name = itemName(itemId);
  return name === itemId ? itemId : `${name} (${itemId})`;
}

/** « Entretien et hygiène » for HOUSEHOLD_1. */
export function deptName(deptId: string): string {
  return DEPT_NAMES[deptId] ?? deptId;
}

/** Replace bare item ids (e.g. in agent reasons) by « name (id) ». */
export function withItemNames(text: string): string {
  return text.replace(/\b(FOODS|HOBBIES|HOUSEHOLD)_\d_\d{3}\b/g, (id) => itemLabel(id));
}
