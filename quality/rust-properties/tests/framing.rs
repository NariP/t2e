use proptest::prelude::*;
use serde_json::json;
use std::io::Cursor;
use t2e_chrome_host::{read_frame, write_frame};

proptest! {
    #![proptest_config(ProptestConfig::with_cases(300))]
    #[test]
    fn arbitrary_unicode_frames_round_trip_without_consuming_the_next_message(first in any::<String>(), second in any::<String>()) {
        let values = [json!({"message":first}),json!({"message":second})];
        let mut stream=Vec::new();
        for value in &values { write_frame(&mut stream,value).unwrap(); }
        let mut cursor=Cursor::new(&stream);
        for value in values {prop_assert_eq!(read_frame(&mut cursor).unwrap(),value);}
        prop_assert_eq!(cursor.position() as usize,stream.len());
    }
    #[test]
    fn a_truncated_frame_never_becomes_a_valid_message(payload in proptest::collection::vec(any::<u8>(),1..2048), offset in any::<usize>()) {
        let value=json!({"bytes":payload});
        let mut frame=Vec::new();write_frame(&mut frame,&value).unwrap();
        let end=offset%frame.len();
        prop_assert!(read_frame(&mut Cursor::new(&frame[..end])).is_err());
    }
}
