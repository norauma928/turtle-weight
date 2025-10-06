"use client"

import React, { useEffect, useMemo, useRef, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";
import { Auth } from "@supabase/auth-ui-react";
import { ThemeSupa } from "@supabase/auth-ui-shared";

import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Table, TableBody, TableHead, TableHeader, TableRow, TableCell } from "@/components/ui/table";

import { Download, Upload, Plus, Save, Trash2, Edit3, BarChart2, FileSpreadsheet, RefreshCcw, LogOut } from "lucide-react";
import { ResponsiveContainer, LineChart, Line, CartesianGrid, XAxis, YAxis, Tooltip, Legend } from "recharts";

// =====================
// Types
// =====================
type Entry = {
  id: string;
  date: string; // YYYY-MM-DD
  weight_g: number; // grams (DB保存)
  turtle: string; // 個体名
  note?: string;
  pooped?: boolean; // 排便したか
};

type CsvEntryInput = {
  date: string;
  weight_g: number;
  turtle: string;
  note?: string;
  pooped?: boolean;
};

// =====================
// Helpers（UIはkg固定、DBはgで保存）
// =====================
function formatDateISO(d: string | Date): string {
  const dt: Date = typeof d === "string" ? new Date(d) : d;
  if (Number.isNaN(dt.getTime())) return "";
  const tz = new Date(dt.getTime() - dt.getTimezoneOffset() * 60000);
  return tz.toISOString().slice(0, 10);
}

function gramsToKg(g: number): number {
  return g / 1000;
}
function kgToGrams(kg: number): number {
  return Math.round(kg * 1000);
}

function parseBoolLike(s: string | undefined): boolean | undefined {
  if (s == null) return undefined;
  const t = String(s).trim().toLowerCase();
  if (["true", "1", "yes", "y", "済", "done"].includes(t)) return true;
  if (["false", "0", "no", "n", "", "未"].includes(t)) return false;
  return undefined;
}

// very small CSV helpers
function parseCSV(text: string): CsvEntryInput[] {
  // header: id,date,weight_g,turtle,note,pooped（idは無視）
  const rows = text.trim().split(/\r?\n/);
  if (rows.length === 0) return [];
  const header = (rows.shift() || "").split(",").map((s) => s.trim());
  const idx = (k: string) => header.indexOf(k);

  const out: CsvEntryInput[] = [];
  for (const row of rows) {
    if (!row.trim()) continue;
    const cols = row
      .split(/,(?=(?:[^"]*\"[^"]*\")*[^"]*$)/)
      .map((s) => s.replace(/^\"|\"$/g, "").replace(/\"\"/g, '"'));

    const dateRaw = cols[idx("date")] || "";
    const weightStr = cols[idx("weight_g")] || cols[idx("weight")] || "";
    const turtle = cols[idx("turtle")] || "";
    const note = cols[idx("note")] || "";
    const poopedStr = idx("pooped") >= 0 ? cols[idx("pooped")] : undefined;

    const date = formatDateISO(dateRaw);
    const weight_g = Number(weightStr);
    const pooped = parseBoolLike(poopedStr);

    if (!date || !turtle || !Number.isFinite(weight_g) || weight_g <= 0) continue;
    out.push({ date, weight_g, turtle, note, pooped });
  }
  return out;
}

function toCSV(entries: Entry[]): string {
  const esc = (s: unknown) => {
    const t = s == null ? "" : String(s);
    return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
  };
  const header = ["id", "date", "weight_g", "turtle", "note", "pooped"].join(",");
  const lines = entries.map((e) => [e.id, e.date, e.weight_g, e.turtle, e.note || "", e.pooped ? "true" : "false"].map(esc).join(","));
  return [header, ...lines].join("\n");
}

// =====================
// Page Component (Auth gate)
// =====================
export default function Page() {
  const [session, setSession] = useState<Session | null>(null);
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);

  if (!session) {
    return (
      <div className="mx-auto max-w-md p-6">
        <h1 className="text-2xl font-bold mb-4">ログイン</h1>
        <Auth supabaseClient={supabase} appearance={{ theme: ThemeSupa }} providers={["google"]} />
      </div>
    );
  }
  return <TurtleWeightApp />;
}

// =====================
// App (after login) — UIはkgのみ
// =====================
function TurtleWeightApp() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [turtles, setTurtles] = useState<string[]>([]);
  const [activeTurtle, setActiveTurtle] = useState<string>("");
  const [range, setRange] = useState<{ from: string; to: string }>({ from: "", to: "" });
  const [editing, setEditing] = useState<Entry | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  // 差分入力モード（人間のみ & 人間+カメ）
  const [useDiffMode, setUseDiffMode] = useState(false);
  const [showNewTurtle, setShowNewTurtle] = useState(false);
  const [newTurtleName, setNewTurtleName] = useState("");
  const [showEntry, setShowEntry] = useState(false);
  const [form, setForm] = useState<{
    id: string;
    date: string;
    weightKg: string; // 直接入力（kg）
    humanKg: string; // 人間のみ（kg）
    humanPlusKg: string; // 人間+カメ（kg）
    note: string;
    turtle: string;
    pooped: boolean;
  }>({
    id: "",
    date: formatDateISO(new Date()),
    weightKg: "",
    humanKg: "",
    humanPlusKg: "",
    note: "",
    turtle: "",
    pooped: false,
  });

  // ---- initial fetch ----
  useEffect(() => {
    supabase
      .from("turtles")
      .select("name")
      .order("name", { ascending: true })
      .then(({ data, error }) => {
        if (!error && data) {
          const names = data.map((r: { name: string }) => r.name);
          setTurtles(names);
          if (!activeTurtle && names.length) setActiveTurtle(names[0]);
        }
      });

    supabase
      .from("entries")
      .select("*")
      .order("date", { ascending: true })
      .then(({ data, error }) => {
        if (!error && data) setEntries(data as Entry[]);
      });

    const ch = supabase
      .channel("entries-realtime")
      .on("postgres_changes", { event: "*", schema: "public", table: "entries" }, () => {
        supabase
          .from("entries")
          .select("*")
          .order("date", { ascending: true })
          .then(({ data }) => data && setEntries(data as Entry[]));
      })
      .subscribe();

    return () => {
      supabase.removeChannel(ch);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- derived ----
  const sortedEntries = useMemo(() => [...entries].sort((a, b) => a.date.localeCompare(b.date)), [entries]);

  const activeEntries = useMemo(() => {
    const list = sortedEntries.filter((e) => !activeTurtle || e.turtle === activeTurtle);
    const from = range.from ? formatDateISO(range.from) : "";
    const to = range.to ? formatDateISO(range.to) : "";
    return list.filter((e) => (!from || e.date >= from) && (!to || e.date <= to));
  }, [sortedEntries, activeTurtle, range]);

  // グラフ：排便あり/なしで系列分け（kg表示）
  const chartData = useMemo(
    () =>
      activeEntries.map((e) => ({
        date: e.date,
        w_clean: !e.pooped ? gramsToKg(e.weight_g) : null,
        w_pooped: e.pooped ? gramsToKg(e.weight_g) : null,
      })),
    [activeEntries]
  );

  const stats = useMemo(() => {
    const list = activeEntries;
    if (list.length === 0)
      return { latest: null as Entry | null, delta: null as number | null, since: null as string | null, avg7: null as number | null };
    const latest = list[list.length - 1];
    const prev = list.length > 1 ? list[list.length - 2] : null;
    const delta = prev ? latest.weight_g - prev.weight_g : null;
    const last7 = list.slice(-7);
    const avg7 = last7.reduce((s, e) => s + e.weight_g, 0) / last7.length;
    return { latest, delta, since: prev?.date || latest.date, avg7 };
  }, [activeEntries]);

  // =====================
  // CRUD (Supabase)
  // =====================
  async function addTurtle(name: string) {
    const clean = name.trim();
    if (!clean) return;
    const { error } = await supabase
	.from("turtles")
  	.upsert({ name: clean }, { onConflict: "user_id,name", ignoreDuplicates: true });
    if (!error) {
      setTurtles((prev) => [...new Set([...prev, clean])]);
      if (!activeTurtle) setActiveTurtle(clean);
    }
  }

  async function createEntry(data: Omit<Entry, "id">) {
    const { data: inserted, error } = await supabase.from("entries").insert(data).select("*").single();
    if (!error && inserted) {
      setEntries((prev) => [...prev, inserted as Entry].sort((a, b) => a.date.localeCompare(b.date)));
    }
  }

  async function updateEntry(id: string, data: Omit<Entry, "id">) {
    const { data: updated, error } = await supabase.from("entries").update(data).eq("id", id).select("*").single();
    if (!error && updated) {
      setEntries((prev) => {
        const idx = prev.findIndex((e) => e.id === id);
        const copy = [...prev];
        copy[idx] = updated as Entry;
        return copy.sort((a, b) => a.date.localeCompare(b.date));
      });
    }
  }

  async function deleteEntryDB(id: string) {
    const { error } = await supabase.from("entries").delete().eq("id", id);
    if (!error) setEntries((prev) => prev.filter((e) => e.id !== id));
  }

  // =====================
  // CSV import/export
  // =====================
  function exportCSV() {
    const csv = toCSV(sortedEntries);
    const fname = `turtle-weight-${formatDateISO(new Date())}.csv`;
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fname;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function importCSV(file: File) {
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const text = String(reader.result || "");
        const rows = parseCSV(text);
        if (!rows.length) return;

        const uniqueNames = [...new Set(rows.map((r) => r.turtle))];
	if (uniqueNames.length) {
  		await supabase
    			.from("turtles")
    			.upsert(uniqueNames.map((name) => ({ name })), {
      				onConflict: "user_id,name",
      		ignoreDuplicates: true,
    		});
	}

        const { data, error } = await supabase.from("entries").insert(rows).select("*");
        if (!error && data) {
          setEntries((prev) => [...prev, ...(data as Entry[])].sort((a, b) => a.date.localeCompare(b.date)));
          setTurtles((prev) => [...new Set([...prev, ...uniqueNames])]);
        }
      } catch (e) {
        console.error(e);
      }
    };
    reader.readAsText(file);
  }

  // =====================
  // UI helpers
  // =====================
  function openNewEntry() {
    setForm({ id: "", date: formatDateISO(new Date()), weightKg: "", humanKg: "", humanPlusKg: "", note: "", turtle: activeTurtle || turtles[0] || "", pooped: false });
    setUseDiffMode(false);
    setEditing(null);
    setShowEntry(true);
  }

  function openEditEntry(e: Entry) {
    setForm({ id: e.id, date: e.date, weightKg: String(gramsToKg(e.weight_g)), humanKg: "", humanPlusKg: "", note: e.note || "", turtle: e.turtle, pooped: !!e.pooped });
    setUseDiffMode(false);
    setEditing(e);
    setShowEntry(true);
  }

  function computeDiffWeightKg(): number | null {
    const h = Number(form.humanKg);
    const hp = Number(form.humanPlusKg);
    if (!Number.isFinite(h) || !Number.isFinite(hp)) return null;
    const diff = hp - h;
    if (diff <= 0) return null;
    return diff; // kg
  }

  async function submitEntry() {
    const date = formatDateISO(form.date);
    const turtle = (form.turtle || "").trim();
    const weightKg = useDiffMode ? computeDiffWeightKg() : Number(form.weightKg);

    if (!date || !turtle || !Number.isFinite(weightKg as number) || (weightKg as number) <= 0) return;

    if (turtle && !turtles.includes(turtle)) await addTurtle(turtle);

    const payload: Omit<Entry, "id"> = {
      date,
      turtle,
      note: form.note || "",
      weight_g: kgToGrams(weightKg as number),
      pooped: !!form.pooped,
    };

    if (form.id) {
      await updateEntry(form.id, payload);
    } else {
      await createEntry(payload);
    }
    setShowEntry(false);
  }

  // =====================
  // Render
  // =====================
  return (
    <div className="mx-auto max-w-5xl p-4 space-y-4">
      <header className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">カメの体重記録</h1>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={exportCSV} className="gap-2">
            <Download className="h-4 w-4" />
            CSV出力
          </Button>
          <Button variant="secondary" onClick={() => fileRef.current?.click()} className="gap-2">
            <Upload className="h-4 w-4" />
            CSV取込
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) importCSV(f);
              e.currentTarget.value = "";
            }}
          />
          <Button variant="outline" className="gap-2" onClick={() => supabase.auth.signOut()}>
            <LogOut className="h-4 w-4" />
            ログアウト
          </Button>
        </div>
      </header>

      <Card>
        <CardContent className="p-4 grid md:grid-cols-3 gap-4 items-end">
          <div className="space-y-2">
            <Label>個体</Label>
            <div className="flex gap-2">
              <Select value={activeTurtle} onValueChange={setActiveTurtle}>
                <SelectTrigger className="w-48">
                  <SelectValue placeholder="選択" />
                </SelectTrigger>
                <SelectContent>
                  {turtles.map((t) => (
                    <SelectItem key={t} value={t}>
                      {t}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button variant="outline" className="gap-1" onClick={() => setShowNewTurtle(true)}>
                <Plus className="h-4 w-4" />
                個体追加
              </Button>
            </div>
          </div>
          <div className="space-y-2">
            <Label>期間（任意）</Label>
            <div className="flex items-center gap-2">
              <Input type="date" value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} className="w-40" />
              <span>〜</span>
              <Input type="date" value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} className="w-40" />
              <Button variant="ghost" onClick={() => setRange({ from: "", to: "" })} className="gap-1">
                <RefreshCcw className="h-4 w-4" />
                クリア
              </Button>
            </div>
          </div>
          <div className="self-end">
            <Button className="gap-2" onClick={openNewEntry}>
              <Plus className="h-4 w-4" />
              測定を追加
            </Button>
          </div>
        </CardContent>
      </Card>

      <Tabs defaultValue="chart" className="w-full">
        <TabsList>
          <TabsTrigger value="chart" className="gap-1">
            <BarChart2 className="h-4 w-4" /> グラフ
          </TabsTrigger>
          <TabsTrigger value="table" className="gap-1">
            <FileSpreadsheet className="h-4 w-4" /> 表
          </TabsTrigger>
        </TabsList>

        <TabsContent value="chart">
          <Card>
            <CardContent className="p-4">
              <div className="h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={chartData} margin={{ top: 10, right: 20, left: 0, bottom: 10 }}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="date" />
                    <YAxis label={{ value: "kg", angle: -90, position: "insideLeft" }} />
                    <Tooltip formatter={(val) => `${val} kg`} />
                    <Legend />
                    {/* 排便なし（実線） */}
                    <Line type="monotone" dataKey="w_clean" name="体重 (kg) 排便なし" dot={true} strokeWidth={2} />
                    {/* 排便あり（点線） */}
                    <Line type="monotone" dataKey="w_pooped" name="体重 (kg) 排便あり" dot={true} strokeDasharray="5 2" strokeWidth={2} />
                  </LineChart>
                </ResponsiveContainer>
              </div>

              <div className="mt-4 grid gap-3 sm:grid-cols-3">
                <Stat label="最新体重" value={stats.latest ? `${gramsToKg(stats.latest.weight_g).toFixed(3)} kg` : "-"} />
                <Stat label={`前回からの増減 (${stats.since || '-'})`} value={stats.delta == null ? '-' : `${gramsToKg(stats.delta).toFixed(3)} kg`} />
                <Stat label="直近7回平均" value={stats.avg7 == null ? '-' : `${gramsToKg(stats.avg7).toFixed(3)} kg`} />
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="table">
          <Card>
            <CardContent className="p-4 overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-32">日付</TableHead>
                    <TableHead className="w-28">体重 (kg)</TableHead>
                    <TableHead>個体</TableHead>
                    <TableHead>排便</TableHead>
                    <TableHead>メモ</TableHead>
                    <TableHead className="w-28">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {activeEntries.map((e) => (
                    <TableRow key={e.id}>
                      <TableCell>{e.date}</TableCell>
                      <TableCell>{gramsToKg(e.weight_g).toFixed(3)}</TableCell>
                      <TableCell>{e.turtle}</TableCell>
                      <TableCell>{e.pooped ? "済" : "—"}</TableCell>
                      <TableCell className="max-w-[24rem] truncate" title={e.note || ""}>
                        {e.note}
                      </TableCell>
                      <TableCell className="flex gap-2">
                        <Button variant="outline" size="icon" onClick={() => openEditEntry(e)}>
                          <Edit3 className="h-4 w-4" />
                        </Button>
                        <Button variant="destructive" size="icon" onClick={() => deleteEntryDB(e.id)}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* New Turtle Dialog */}
      <Dialog open={showNewTurtle} onOpenChange={setShowNewTurtle}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>個体を追加</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="tname">名前</Label>
            <Input id="tname" value={newTurtleName} onChange={(e) => setNewTurtleName(e.target.value)} placeholder="例：コロ助" />
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setShowNewTurtle(false)}>
              キャンセル
            </Button>
            <Button
              onClick={async () => {
                await addTurtle(newTurtleName);
                setNewTurtleName("");
                setShowNewTurtle(false);
              }}
              className="gap-1"
            >
              <Save className="h-4 w-4" />
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Entry Dialog */}
      <Dialog open={showEntry} onOpenChange={setShowEntry}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing ? "測定を編集" : "測定を追加"}</DialogTitle>
          </DialogHeader>

          {/* 入力モード切替（差分） */}
          <div className="mb-2 flex items-center gap-3">
            <input id="diffmode" type="checkbox" className="h-4 w-4" checked={useDiffMode} onChange={(e) => setUseDiffMode(e.target.checked)} />
            <Label htmlFor="diffmode" className="cursor-pointer">
              差分から体重を計算する（人間のみ & 人間+カメ）
            </Label>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="edate">日付</Label>
              <Input id="edate" type="date" value={form.date} onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))} />
            </div>

            {/* 排便済みチェック */}
            <div className="space-y-2">
              <Label>排便</Label>
              <div className="flex items-center gap-2 h-10">
                <input id="epooped" type="checkbox" className="h-4 w-4" checked={form.pooped} onChange={(e) => setForm((f) => ({ ...f, pooped: e.target.checked }))} />
                <Label htmlFor="epooped" className="cursor-pointer">
                  測定時に排便を済ませた
                </Label>
              </div>
            </div>

            {/* 直接入力 or 差分入力（kgのみ） */}
            {!useDiffMode ? (
              <div className="space-y-2">
                <Label htmlFor="eweight">体重 (kg)</Label>
                <Input
                  id="eweight"
                  type="number"
                  inputMode="decimal"
                  step="0.001"
                  min="0"
                  value={form.weightKg}
                  onChange={(e) => setForm((f) => ({ ...f, weightKg: e.target.value }))}
                  placeholder="0.500"
                />
              </div>
            ) : (
              <>
                <div className="space-y-2">
                  <Label htmlFor="ehuman">人間のみの体重 (kg)</Label>
                  <Input
                    id="ehuman"
                    type="number"
                    inputMode="decimal"
                    step="0.1"
                    min="0"
                    value={form.humanKg}
                    onChange={(e) => {
                      const humanKg = e.target.value;
                      setForm((f) => ({ ...f, humanKg }));
                    }}
                    placeholder="60.0"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ehp">人間 + カメの体重 (kg)</Label>
                  <Input
                    id="ehp"
                    type="number"
                    inputMode="decimal"
                    step="0.1"
                    min="0"
                    value={form.humanPlusKg}
                    onChange={(e) => {
                      const humanPlusKg = e.target.value;
                      setForm((f) => ({ ...f, humanPlusKg }));
                    }}
                    placeholder="60.5"
                  />
                </div>
                <div className="space-y-1 sm:col-span-2">
                  <div className="text-sm text-muted-foreground">計算されたカメのみの体重（推定）</div>
                  <div className="text-lg font-semibold">
                    {(() => {
                      const val = computeDiffWeightKg();
                      return val ? `${val.toFixed(3)} kg` : "—";
                    })()}
                  </div>
                </div>
              </>
            )}

            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="enote">メモ</Label>
              <Input id="enote" value={form.note} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} placeholder="食欲や排便状況など" />
            </div>
          </div>

          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setShowEntry(false)}>
              キャンセル
            </Button>
            <Button onClick={submitEntry} className="gap-1">
              <Save className="h-4 w-4" />
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <footer className="text-xs text-muted-foreground text-center py-4">
        入力はkg固定です（保存は内部でg換算）。CSVでバックアップ／移行も可能です。
      </footer>
    </div>
  );
}

// ---------------------
function Stat(props: { label: string; value: string }) {
  return (
    <div className="rounded-2xl border p-3">
      <div className="text-sm text-muted-foreground">{props.label}</div>
      <div className="text-xl font-semibold">{props.value}</div>
    </div>
  );
}
