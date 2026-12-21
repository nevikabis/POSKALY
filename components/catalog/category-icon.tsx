import { Apple } from "@/components/icons/i/apple";
import { Baby } from "@/components/icons/i/baby";
import { Backpack } from "@/components/icons/i/backpack";
import { Bath } from "@/components/icons/i/bath";
import { Battery } from "@/components/icons/i/battery";
import { BedDouble } from "@/components/icons/i/bed-double";
import { Beef } from "@/components/icons/i/beef";
import { Beer } from "@/components/icons/i/beer";
import { Bike } from "@/components/icons/i/bike";
import { Bone } from "@/components/icons/i/bone";
import { BookOpen } from "@/components/icons/i/book-open";
import { Briefcase } from "@/components/icons/i/briefcase";
import { Brush } from "@/components/icons/i/brush";
import { Cable } from "@/components/icons/i/cable";
import { Cake } from "@/components/icons/i/cake";
import { Camera } from "@/components/icons/i/camera";
import { Candy } from "@/components/icons/i/candy";
import { Car } from "@/components/icons/i/car";
import { Carrot } from "@/components/icons/i/carrot";
import { Cigarette } from "@/components/icons/i/cigarette";
import { Citrus } from "@/components/icons/i/citrus";
import { Coffee } from "@/components/icons/i/coffee";
import { Cookie } from "@/components/icons/i/cookie";
import { CookingPot } from "@/components/icons/i/cooking-pot";
import { Croissant } from "@/components/icons/i/croissant";
import { CupSoda } from "@/components/icons/i/cup-soda";
import { Drumstick } from "@/components/icons/i/drumstick";
import { Dumbbell } from "@/components/icons/i/dumbbell";
import { Egg } from "@/components/icons/i/egg";
import { Fish } from "@/components/icons/i/fish";
import { Flower } from "@/components/icons/i/flower";
import { Flower2 } from "@/components/icons/i/flower-2";
import { Footprints } from "@/components/icons/i/footprints";
import { Fuel } from "@/components/icons/i/fuel";
import { Gamepad2 } from "@/components/icons/i/gamepad-2";
import { Gem } from "@/components/icons/i/gem";
import { Gift } from "@/components/icons/i/gift";
import { Glasses } from "@/components/icons/i/glasses";
import { GlassWater } from "@/components/icons/i/glass-water";
import { Hammer } from "@/components/icons/i/hammer";
import { Headphones } from "@/components/icons/i/headphones";
import { HeartPulse } from "@/components/icons/i/heart-pulse";
import { House } from "@/components/icons/i/house";
import { IceCreamCone } from "@/components/icons/i/ice-cream-cone";
import { Lamp } from "@/components/icons/i/lamp";
import { Laptop } from "@/components/icons/i/laptop";
import { Leaf } from "@/components/icons/i/leaf";
import { Milk } from "@/components/icons/i/milk";
import { Package } from "@/components/icons/i/package";
import { Paintbrush } from "@/components/icons/i/paintbrush";
import { PartyPopper } from "@/components/icons/i/party-popper";
import { PawPrint } from "@/components/icons/i/paw-print";
import { PencilLine } from "@/components/icons/i/pencil-line";
import { Pill } from "@/components/icons/i/pill";
import { Pizza } from "@/components/icons/i/pizza";
import { Plug } from "@/components/icons/i/plug";
import { Printer } from "@/components/icons/i/printer";
import { Refrigerator } from "@/components/icons/i/refrigerator";
import { Salad } from "@/components/icons/i/salad";
import { Scissors } from "@/components/icons/i/scissors";
import { ShoppingBag } from "@/components/icons/i/shopping-bag";
import { ShoppingBasket } from "@/components/icons/i/shopping-basket";
import { Shirt } from "@/components/icons/i/shirt";
import { ShowerHead } from "@/components/icons/i/shower-head";
import { Smartphone } from "@/components/icons/i/smartphone";
import { Snowflake } from "@/components/icons/i/snowflake";
import { Sofa } from "@/components/icons/i/sofa";
import { Soup } from "@/components/icons/i/soup";
import { Sparkles } from "@/components/icons/i/sparkles";
import { SprayCan } from "@/components/icons/i/spray-can";
import { Sprout } from "@/components/icons/i/sprout";
import { Stethoscope } from "@/components/icons/i/stethoscope";
import { Store } from "@/components/icons/i/store";
import { Tag } from "@/components/icons/i/tag";
import { Tent } from "@/components/icons/i/tent";
import { ToyBrick } from "@/components/icons/i/toy-brick";
import { Tv } from "@/components/icons/i/tv";
import { Utensils } from "@/components/icons/i/utensils";
import { WashingMachine } from "@/components/icons/i/washing-machine";
import { Watch } from "@/components/icons/i/watch";
import { Wheat } from "@/components/icons/i/wheat";
import { Wine } from "@/components/icons/i/wine";
import { Wrench } from "@/components/icons/i/wrench";
import type { LucideIcon } from "@/components/icons/types";
import { isCategoryIcon, type CategoryIconKey } from "@/lib/catalog/category-icons";

/** Each key of lib/catalog/category-icons.ts, drawn. */
export const CATEGORY_ICON_COMPONENTS = {
  grocery: ShoppingBasket,
  fruits: Apple,
  vegetables: Carrot,
  meat: Beef,
  poultry: Drumstick,
  fish: Fish,
  eggs: Egg,
  dairy: Milk,
  bakery: Croissant,
  cakes: Cake,
  frozen: Snowflake,
  "ice-cream": IceCreamCone,
  snacks: Cookie,
  sweets: Candy,
  grains: Wheat,
  cooking: CookingPot,
  soup: Soup,
  "fast-food": Pizza,
  salad: Salad,
  spices: Leaf,
  coffee: Coffee,
  "soft-drinks": CupSoda,
  water: GlassWater,
  juice: Citrus,
  wine: Wine,
  beer: Beer,
  baby: Baby,
  health: HeartPulse,
  pharmacy: Pill,
  medical: Stethoscope,
  "personal-care": ShowerHead,
  beauty: Sparkles,
  makeup: Brush,
  bath: Bath,
  household: House,
  cleaning: SprayCan,
  laundry: WashingMachine,
  kitchen: Utensils,
  appliances: Refrigerator,
  furniture: Sofa,
  bedding: BedDouble,
  lighting: Lamp,
  garden: Flower2,
  plants: Sprout,
  tools: Hammer,
  hardware: Wrench,
  paint: Paintbrush,
  electronics: Plug,
  phones: Smartphone,
  computers: Laptop,
  audio: Headphones,
  tv: Tv,
  cameras: Camera,
  batteries: Battery,
  cables: Cable,
  printers: Printer,
  clothing: Shirt,
  shoes: Footprints,
  bags: ShoppingBag,
  backpacks: Backpack,
  jewelry: Gem,
  watches: Watch,
  eyewear: Glasses,
  toys: ToyBrick,
  games: Gamepad2,
  books: BookOpen,
  stationery: PencilLine,
  gifts: Gift,
  party: PartyPopper,
  flowers: Flower,
  sports: Dumbbell,
  outdoor: Tent,
  bikes: Bike,
  pets: PawPrint,
  "pet-food": Bone,
  automotive: Car,
  fuel: Fuel,
  tobacco: Cigarette,
  office: Briefcase,
  services: Scissors,
  general: Package,
  store: Store,
  offers: Tag,
} satisfies Record<CategoryIconKey, LucideIcon>;

/** A category's built-in icon, or nothing when it has none (or a key this build does not know). */
export function CategoryIcon({ icon, className }: { icon: string | null | undefined; className?: string }) {
  if (!isCategoryIcon(icon)) return null;
  const Icon = CATEGORY_ICON_COMPONENTS[icon];
  return <Icon aria-hidden className={className} />;
}
