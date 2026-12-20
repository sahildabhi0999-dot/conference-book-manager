import { Badge } from "@/components/ui/badge";

export default function StatusPill({ active }: { active: boolean }) {
  return (
    <Badge className={`status-pill${active ? " status-active" : ""}`} variant="plain">
      {active ? "Active" : "Inactive"}
    </Badge>
  );
}
