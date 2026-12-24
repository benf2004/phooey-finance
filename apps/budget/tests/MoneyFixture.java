import com.healthmarketscience.jackcess.*;
import static com.healthmarketscience.jackcess.DataType.*;
import java.math.BigDecimal;
import java.nio.file.Path;
import java.time.LocalDateTime;

class MoneyFixture {
 public static void main(String[] args) throws Exception {
  try (Database db = new DatabaseBuilder(Path.of(args[0])).setFileFormat(Database.FileFormat.V2000).create()) {
    db.setDateTimeType(DateTimeType.LOCAL_DATE_TIME);
    new TableBuilder("ACCT").addColumn(new ColumnBuilder("hacct",LONG)).addColumn(new ColumnBuilder("szFull",TEXT)).toTable(db).addRow(7,"Example Checking");
    new TableBuilder("PAY").addColumn(new ColumnBuilder("hpay",LONG)).addColumn(new ColumnBuilder("szFull",TEXT)).toTable(db).addRow(1,"Coffee, Inc.");
    new TableBuilder("CAT").addColumn(new ColumnBuilder("hcat",LONG)).addColumn(new ColumnBuilder("szFull",TEXT)).toTable(db).addRow(2,"Groceries");
    var t=new TableBuilder("TRN").addColumn(new ColumnBuilder("htrn",LONG)).addColumn(new ColumnBuilder("hacct",LONG))
      .addColumn(new ColumnBuilder("dt",SHORT_DATE_TIME)).addColumn(new ColumnBuilder("amt",MONEY))
      .addColumn(new ColumnBuilder("lHpay",LONG)).addColumn(new ColumnBuilder("hcat",LONG))
      .addColumn(new ColumnBuilder("mMemo",TEXT)).addColumn(new ColumnBuilder("frq",LONG)).addColumn(new ColumnBuilder("grftt",LONG)).toTable(db);
    t.addRow(3,7,LocalDateTime.of(2026,6,3,0,0),new BigDecimal("-5.01"),1,2,"=formula", -1,0);
    t.addRow(4,7,LocalDateTime.of(2026,6,3,0,0),new BigDecimal("-5.01"),1,2,"split", -1,32);
  }
 }
}
