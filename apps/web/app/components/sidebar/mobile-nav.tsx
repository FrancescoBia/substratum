import Logo from "@repo/ui/assets/logo/substratum_logo.svg?react";
import { Button } from "@repo/ui/components/button";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@repo/ui/components/sheet";
import { MenuIcon } from "lucide-react";
import { type ComponentProps, useEffect, useState } from "react";
import { Link, useLocation } from "react-router";
import { Sidebar, TriageLink } from "./sidebar";

/** Where the sidebar becomes a column again: Tailwind's `lg`. */
const WIDE = "(width >= 64rem)";

/**
 * The library's navigation below `lg`, where a 280px column would leave a phone
 * or a portrait tablet too little room for the tiles: a bar along the top with
 * the way into Triage, and the sidebar itself in a drawer from the left.
 *
 * The bar sticks to the top of the page rather than the page scrolling inside a
 * frame under it, because a phone only collapses its address bar, and only
 * scrolls to the top on a tap of the status bar, for a page that scrolls itself.
 */
export function MobileNav(props: Omit<ComponentProps<typeof Sidebar>, "className">) {
  const location = useLocation();
  // Open for the location it was opened on. Anything picked in the drawer is
  // somewhere to go, so arriving anywhere closes it.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === location.key;
  const setOpen = (next: boolean) => setOpenOn(next ? location.key : null);

  // Nothing opens it once the window is wide enough to have the column, so it
  // must not be left open behind it either.
  useEffect(() => {
    const wide = window.matchMedia(WIDE);
    const onChange = () => wide.matches && setOpenOn(null);
    wide.addEventListener("change", onChange);
    return () => wide.removeEventListener("change", onChange);
  }, []);

  return (
    <header className="bg-background/85 sticky top-0 z-40 border-b pt-[env(safe-area-inset-top)] backdrop-blur-md lg:hidden">
      <div className="flex h-14 items-center gap-1 px-2 sm:px-4">
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetTrigger
            render={
              <Button variant="ghost" size="icon-lg" aria-label="Open navigation">
                <MenuIcon />
              </Button>
            }
          />
          <SheetContent
            side="left"
            showCloseButton={false}
            // A drawer that slides the whole way in, on the same decelerating
            // curve as the viewer, rather than the sheet's short nudge and fade.
            className="bg-background gap-0 data-[side=left]:w-[min(20rem,85vw)] overscroll-contain pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] duration-(--lightbox-duration) ease-(--lightbox-ease) data-ending-style:opacity-100 data-starting-style:opacity-100 data-[side=left]:data-ending-style:-translate-x-full data-[side=left]:data-starting-style:-translate-x-full data-[side=left]:sm:max-w-none"
          >
            <SheetTitle className="sr-only">Navigation</SheetTitle>
            <Sidebar {...props} className="min-h-0 w-full flex-1" />
          </SheetContent>
        </Sheet>

        <Link
          to="/"
          aria-label="Stream"
          title="Stream"
          className="text-foreground inline-flex rounded-md p-1.5"
        >
          <Logo className="size-6 shrink-0" />
        </Link>

        <span className="grow" />
        <TriageLink count={props.untriagedCount} className="h-9 px-3" />
      </div>
    </header>
  );
}
