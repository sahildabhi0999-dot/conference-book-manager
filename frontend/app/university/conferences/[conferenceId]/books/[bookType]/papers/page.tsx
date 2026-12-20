import { notFound, redirect } from "next/navigation";

type Props = {
  params: Promise<{ conferenceId: string; bookType: string }>;
};

export default async function PapersPage({ params }: Props) {
  const { conferenceId, bookType } = await params;
  if (bookType !== "research-paper") notFound();

  redirect(
    `/university/conferences/${encodeURIComponent(conferenceId)}/books/research-paper`,
  );
}
