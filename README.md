# MORI Admin

App quản lý đăng ký cho ME.MORI Class (moriclass.com). Một người dùng (chủ lớp), ưu tiên điện thoại.

## Luồng hoạt động

```
Form moriclass.com ─▶ Apps Script nhận đăng ký (đã có, ở repo website)
                         ├─ thêm dòng vào Google Trang tính, tab DangKy (status = new)
                         └─ gửi email báo cho chủ lớp
App này (Apps Script riêng, chỉ chủ lớp) ─▶ đọc tab DangKy và Workshop, cập nhật cột I đến M,
                                              gửi thư xác nhận khi chủ lớp bấm nút
```

Chủ lớp liên hệ học viên qua Zalo, điện thoại hoặc email, ghi nhật ký tư vấn, rồi xác nhận thủ công. Không có thanh toán trực tuyến, không đối soát ngân hàng: nhãn "Khách báo đã chuyển khoản" chỉ là khách tự báo, chủ lớp phải tự kiểm tra tài khoản.

## Thư xác nhận

Nút **Xác nhận & gửi thư** trong chi tiết đăng ký hỏi lại, rồi máy chủ đặt `confirmed` và gửi thư (tên, workshop, lịch, địa điểm, số tiền) tới email **đọc từ Trang tính**. Gửi thành công thì nhật ký thêm dòng `Đã gửi thư xác nhận đến <email>`; dòng này chặn gửi lại, trừ khi chủ lớp bấm **Gửi lại** và xác nhận. Gửi lỗi thì đăng ký vẫn là `confirmed`, app báo chưa gửi và không ghi dòng đã gửi. Không có email hợp lệ thì nút bị vô hiệu. Số tiền lấy từ cột O, nếu trống thì lấy giá hiện tại của workshop.

## Cấu trúc repo

| Đường dẫn | Nội dung |
|---|---|
| `apps-script/Code.gs` | Máy chủ: xác thực chủ lớp, đọc và ghi Trang tính |
| `apps-script/Index.html` | Giao diện (một file). Mở trực tiếp trong trình duyệt để xem thử bằng dữ liệu mẫu |
| `apps-script/appsscript.json` | Manifest: múi giờ, quyền, chế độ triển khai |
| `test/code.test.mjs` | Kiểm thử logic với Trang tính giả (`node --test test/code.test.mjs`) |
| `docs/DEPLOY.md` | Các bước triển khai và kiểm tra trên Trang tính thật |
| `docs/PROMPT-*.md` | Prompt giao việc |

## Dữ liệu: tab `DangKy`

Hàng 1, cột A đến M, đúng thứ tự (app dừng lại nếu tiêu đề khác):

`id | createdAt | name | phone | email | workshop | preferredContact | message | status | note | contactLog | confirmedAt | updatedAt`

- Website ghi A đến H và đặt `status` = `new`. **App không bao giờ sửa A đến H.**
- Cột N đến P (`intent | amount | paidClaimedAt`) do website ghi, app chỉ đọc. Thiếu cột hoặc ô trống vẫn chạy; cột chỉ được đọc khi tiêu đề đúng tên.
- App chỉ ghi I đến M của đúng một dòng, tìm theo `id`: `status`, `note`, `contactLog`, `confirmedAt`, `updatedAt`.
- Trạng thái hợp lệ: `new`, `contacted`, `confirmed`, `cancelled`.
- Tên workshop lấy từ tab `Workshop`. Mã không có trong tab thì hiện nguyên văn (riêng `F2` hiện "Lớp F2").
- Cột `phone` là văn bản thuần nên giữ số 0 đầu. App đọc theo giá trị hiển thị.
- Bốn dòng `[KIỂM TRA HỆ THỐNG]` (DK0001 đến DK0004) vẫn hiện trong danh sách, có nhãn "Kiểm tra", nhưng **không tính vào thống kê**. Không có thao tác xóa trong app.

### Định dạng `contactLog`

Văn bản thuần, mỗi mục một dòng, chỉ nối thêm vào cuối:

```
2026-11-14 10:42 | Đã gọi, hẹn 17h
2026-11-14 10:43 | Trạng thái: Mới → Đang tư vấn
```

Chọn định dạng này vì đọc được ngay trong Trang tính và nối thêm không cần đọc lại cả ô. Dữ liệu cũ không bị chuyển đổi: nếu ô đã có nội dung khác định dạng, app giữ nguyên và nối mục mới xuống dưới; khi hiển thị, dòng không theo mẫu hiện không kèm giờ. Giờ là giờ Việt Nam. Mỗi mục tối đa 1.000 ký tự, cả ô tối đa 45.000 ký tự.

`confirmedAt` được ghi khi chuyển sang `confirmed`. Nếu sau đó hủy, `confirmedAt` giữ nguyên làm lịch sử, thống kê chỉ đếm theo `status`. `updatedAt` đổi sau mỗi lần ghi và dùng làm "phiên bản" để phát hiện xung đột.

## Bảo mật

- Không có API công khai. App là một Apps Script **riêng**, triển khai `Execute as: Me`, `Who has access: Only myself`.
- Mọi hàm đọc và ghi (`apiLoad`, `apiUpdate`, `apiSendConfirmation`, `apiSaveWorkshop`, `apiSaveBank`) kiểm tra ở máy chủ: email người dùng phải trùng `OWNER_EMAIL`. Thiếu cấu hình hoặc không xác định được email thì từ chối. Ẩn nút ở giao diện không phải là biện pháp bảo vệ.
- Cấu hình (`SPREADSHEET_ID`, `OWNER_EMAIL`) nằm trong Script Properties, không trong mã.
- Ghi: dùng `LockService`, tìm dòng theo `id` và kiểm tra lại `id` ngay trước khi ghi, so `updatedAt` để phát hiện hai phiên ghi chồng nhau (trả lỗi xung đột kèm bản mới nhất, không ghi đè), ép ô ghi về định dạng văn bản thuần để `=...` không thành công thức, rồi đọc lại để xác nhận A đến H không đổi và I đến M đúng giá trị.
- Nội dung do học viên nhập luôn được escape khi hiển thị.
- App chỉ gửi email khi chủ lớp bấm nút xác nhận (quyền `script.send_mail`), không đụng endpoint nhận đăng ký công khai.
- Lưu ý: hai Apps Script khác nhau không dùng chung khóa. Website chỉ thêm dòng ở cuối, app chỉ ghi vào một dòng đã có, và app kiểm tra lại `id` trước khi ghi, nên hai bên không đè nhau.

## Màn "Workshop": tab `Workshop` và `CaiDat`

Chủ lớp cài đặt ngay trong app, không cần mở Trang tính.

- Tab `Workshop`, hàng 1: `code | title | schedule | price | capacity | open | description | location`. Cột H `location` (địa điểm) được app tự thêm khi còn trống, tab cũ 7 cột vẫn đọc được. Lịch học chọn bằng nút buổi và thứ rồi bấm Thêm, nhiều mục nối bằng `; ` (ví dụ `Tối Thứ 2; Chiều Thứ 3`, tối đa 200 ký tự), giá và địa điểm có nút điền sẵn. `open` là `yes` hoặc `no`. Giá và sức chứa là số nguyên không âm hoặc để trống (sức chứa trống là không giới hạn).
- Thêm, sửa, công tắc Mở/Tạm đóng, chép link `https://moriclass.com/dangky-workshop.html?w=<code>`. Không có xóa. Không mở được khi thiếu tên.
- Mã tự gợi ý từ tên (không dấu, viết hoa), khớp `^[A-Za-z0-9_-]{1,20}$`, không trùng (không phân biệt hoa thường), không tạo `F2`, không đổi sau khi tạo.
- Tab `CaiDat`, cột A khóa (`bank_name`, `bank_account`, `bank_holder`), cột B giá trị. Số tài khoản lưu dạng văn bản (giữ số 0 đầu), app hỏi lại trước khi lưu. **Ảnh QR trên web là ảnh cố định, đổi tài khoản thì phải thay ảnh QR.**
- Máy chủ (`apiSaveWorkshop`, `apiSaveBank`): chỉ chủ lớp, `LockService`, kiểm đầu vào, ghi dạng văn bản thuần, đọc lại xác nhận, báo xung đột nếu dữ liệu đã đổi nơi khác. Tự tạo tab hoặc tiêu đề còn thiếu; tiêu đề lạ (hoặc khóa ngân hàng bị lặp) thì dừng. Không đụng dòng khác hay tab `DangKy`.

## Kiểm thử

- `node --test test/code.test.mjs`: kiểm thử logic với Trang tính và MailApp giả (quyền, đọc, chuyển trạng thái, A đến H không đổi, xung đột, công thức, nhật ký, đầu vào sai, cột N đến P, tab Workshop, thư xác nhận, lưu workshop và tài khoản). Đây là mô phỏng dịch vụ Google, **không thay thế** kiểm tra trên Trang tính thật.
- Danh sách kiểm tra trên Trang tính thật: `docs/DEPLOY.md`.
