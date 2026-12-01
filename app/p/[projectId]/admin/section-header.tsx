/** 섹션 머리. 화면 머리는 h2, 한 화면 안의 묶음 소제목은 level="h3"(같은 모양에 조금 작게). */
export function SectionHeader({
  id,
  title,
  description,
  level = "h2",
}: {
  id: string;
  title: string;
  description?: string;
  level?: "h2" | "h3";
}) {
  const Heading = level;
  return (
    <div className="mb-6 flex flex-col gap-1.5">
      <Heading id={id} className={level === "h2" ? "text-xl font-semibold leading-[1.4]" : "text-lg font-semibold leading-[1.4]"}>
        {title}
      </Heading>
      {description && <p className="max-w-prose text-sm leading-[1.75] text-muted-text">{description}</p>}
    </div>
  );
}
