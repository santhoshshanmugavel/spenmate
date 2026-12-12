import { redirect } from "next/navigation";

/** /cash-flow/commitments is superseded by /cash-flow/upcoming (adds goals support). */
export default function CommitmentsRedirectPage() {
  redirect("/cash-flow/upcoming");
}
