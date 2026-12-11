import { getCurrentUserForRequest } from "@/lib/current-user";
import { SignedOutScreen } from "../_shell/signed-out";
import { SearchScreen } from "./search-screen";

// Opened again within 30 seconds, the page shows the copy the router kept, with no request (issue 294, see ../loading.tsx).
export const unstable_dynamicStaleTime = 30;

// Search: find any title and open its card (VISION: Search). ?q= holds the
// query, so Back from a card and a reload search the same query (Back also
// keeps the rows already loaded: search-screen.tsx).
export default async function SearchPage({ searchParams }: PageProps<"/search">) {
  // Checked here too, not only in the shell layout, which a client navigation does not re-run.
  if (!(await getCurrentUserForRequest())) return <SignedOutScreen />;
  const { q } = await searchParams;
  return <SearchScreen initialQuery={typeof q === "string" ? q : ""} />;
}
