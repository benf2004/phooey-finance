// Offline adapter for ordinary, unprotected Jet-based Money exports.
// Refuse linked tables, disable expression evaluation and only read cash rows.
// See docs/budget-files.md for the supported subset and runtime.
import com.healthmarketscience.jackcess.*;
import java.io.IOException;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.time.LocalDateTime;
import java.util.*;
import static java.nio.file.StandardOpenOption.CREATE_NEW;

class MoneyCsv {
  static String first(Row row, String... fields) {
    for (String field : fields)
      for (var entry : row.entrySet())
        if (field.equalsIgnoreCase(entry.getKey()) && entry.getValue() != null)
          return entry.getValue().toString().trim();
    return "";
  }

  static String csv(String text) {
    if (text.stripLeading().matches("(?s)^[=+@-].*")) text = "'" + text;
    return "\"" + text.replace("\"", "\"\"") + "\"";
  }

  static Map<String,String> names(Database db, String table, String id) throws IOException {
    var index = new HashMap<String,String>();
    Table rows = db.getTable(table);
    if (rows != null) for (Row row : rows)
      index.put(first(row, id), first(row,"szFull","szName","szShort"));
    return index;
  }

  static void convert(Path file, Path directory) throws IOException {
    if (!Files.isRegularFile(file) || Files.size(file) > 250_000_000)
      throw new IOException("Use a local statement up to 250 MB.");
    try (Database db = new DatabaseBuilder(file).setReadOnly(true).open()) {
      db.setLinkResolver((source,name)->{throw new IOException("Linked databases are unsupported.");});
      db.setEvaluateExpressions(false);
      db.setDateTimeType(DateTimeType.LOCAL_DATE_TIME);
      var accounts = names(db, "ACCT", "hacct");
      var categories = names(db, "CAT", "hcat");
      var payees = names(db, "PAY", "hpay");
      Table ledger = db.getTable("TRN");
      if (accounts.isEmpty() || ledger == null) throw new IOException("Missing ACCT or TRN.");
      var exports = new TreeMap<String,List<String>>();
      int skipped=0, count=0;
      for (Row row : ledger) {
        String account=first(row,"hacct"), id=first(row,"htrn");
        String flags=first(row,"grftt"), frequency=first(row,"frq");
        String action=first(row,"act"), security=first(row,"hsec"), linked=first(row,"hacctLink");
        if (!accounts.containsKey(account) || !account.matches("[0-9]+") || !id.matches("[0-9]+")
            || !flags.matches("[01]") || !frequency.equals("-1") || !action.matches("0?")
            || !security.matches("0?") || !linked.matches("0?")) {
          skipped++; continue;
        }
        try {
          var date=LocalDateTime.parse(first(row,"dt")).toLocalDate();
          var amount=new BigDecimal(first(row,"amt")).stripTrailingZeros();
          if (date.getYear()<1900 || date.getYear()>2199 || amount.signum()==0) { skipped++; continue; }
          String note=first(row,"mMemo");
          String payee=payees.getOrDefault(first(row,"lHpay","hpay"),"");
          if (payee.isEmpty()) payee=note.isEmpty()?"Money entry "+id:note;
          String category=categories.getOrDefault(first(row,"hcat"),"");
          String line=String.join(",",date.toString(),csv(payee),amount.toPlainString(),
            csv(category),csv(note),csv(accounts.get(account)),csv("money-"+account+"-"+id));
          exports.computeIfAbsent(account,k->new ArrayList<>()).add(line);
          count++;
        } catch (NumberFormatException | java.time.DateTimeException e) { skipped++; }
      }
      if (count==0) throw new IOException("No supported posted cash transactions.");
      Files.createDirectory(directory);
      for (var entry : exports.entrySet()) {
        int n=0, part=1;
        var lines=new StringBuilder("Date,Payee,Amount,Category,Notes,Account,Reference\r\n");
        for (String line : entry.getValue()) {
          if (n==5000 || lines.length()+line.length()>450_000) {
            write(directory,entry.getKey(),part++,lines);
            n=0;
            lines.setLength(0);
            lines.append("Date,Payee,Amount,Category,Notes,Account,Reference\r\n");
          }
          lines.append(line).append("\r\n");
          n++;
        }
        if (n>0)write(directory,entry.getKey(),part,lines);
      }
      System.out.printf("Exported %d posted cash rows by account. Skipped %d unsupported rows. Review the amounts, categories and account currencies in Budget.%n",count,skipped);
    }
  }

  static void write(Path directory,String id,int part,StringBuilder rows) throws IOException {
    Files.writeString(directory.resolve("account-"+id+"-"+part+".csv"),rows,StandardCharsets.UTF_8,CREATE_NEW);
  }

  public static void main(String[] args) {
    if (args.length!=2) throw new IllegalArgumentException("MoneyCsv.java INPUT.mny NEW_OUTPUT_DIRECTORY");
    try { convert(Path.of(args[0]),Path.of(args[1])); }
    catch (Exception e) {
      System.err.println("No complete export. Use a readable, unprotected Jet Money file and a new output folder, or export QIF from Money.");
      System.exit(1);
    }
  }
}
