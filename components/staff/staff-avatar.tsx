import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";

/** Up to two initials: "Ana Lima" → "AL", "ana@x.com" → "A". */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0]![0], words.at(-1)![0]] : [words[0]?.[0]];
  return letters.filter(Boolean).join("").toUpperCase() || "?";
}

/**
 * A person's avatar: the picture, else their initials on a colour their id picks (B12, S-C-14), so two people with the
 * same initials differ and one person keeps their colour on every screen. Without an id the colour comes from the name.
 */
export function StaffAvatar({ name, image, id, className }: { name: string; image?: string; id?: string; className?: string }) {
  return (
    <Avatar className={cn("h-9 w-9 shrink-0", className)}>
      {image ? <AvatarImage src={image} alt="" /> : null}
      <AvatarFallback seed={id ?? name} className="text-xs font-semibold">{initialsOf(name)}</AvatarFallback>
    </Avatar>
  );
}
