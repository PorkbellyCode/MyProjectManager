export function SettingsCard({ title, id, children }: { title: string; id: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3 rounded-[14px] border border-line bg-surface p-5">
      <h3 id={id} className="text-[17px] font-semibold">
        {title}
      </h3>
      {children}
    </section>
  );
}
