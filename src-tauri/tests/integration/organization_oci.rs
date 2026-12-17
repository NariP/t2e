use serde_json::json;
use std::{fs, os::unix::fs::PermissionsExt};
use t2e::artifacts::{oci, HttpAction};
#[test]
fn oracle_runner_uses_selected_profile_region_resource_and_fixed_arguments_only() {
    let root = tempfile::tempdir().unwrap();
    let bin = root.path().join("fixture-oci");
    fs::write(
        &bin,
        r#"#!/bin/sh
printf '%s\n' "$@" > "$HOME/arguments"
printf '{"data":{"id":"synthetic"}}'
"#,
    )
    .unwrap();
    fs::set_permissions(&bin, fs::Permissions::from_mode(0o700)).unwrap();
    let mut request=HttpAction{own_server:false,auth: Default::default(), response: Default::default(),oracle_cli:true,public_no_credentials:false,url:"https://devops.us-ashburn-1.oci.oraclecloud.com/20210630/deployPipelines/ocid1.pipeline.fake".parse().unwrap(),organization:"org".into(),connector_id:"fixture".into(),account:None,requires_auth:true,method:"POST",etag:None,headers:vec![],body:Some(json!({"pipelineId":"ocid1.pipeline.fake"}))};
    assert_eq!(
        oci::invoke_with(&bin, root.path(), &request, b"fixture-profile").unwrap()["data"]["id"],
        "synthetic"
    );
    let args = fs::read_to_string(root.path().join("arguments")).unwrap();
    assert!(args.starts_with("devops\ndeployment\ncreate-pipeline-deployment\n--pipeline-id\nocid1.pipeline.fake\n--profile\nfixture-profile\n--region\nus-ashburn-1\n"));
    fs::remove_file(root.path().join("arguments")).unwrap();
    request.body = Some(json!({"pipelineId":"different"}));
    assert!(oci::invoke_with(&bin, root.path(), &request, b"fixture-profile").is_err());
    assert!(oci::invoke_with(&bin, root.path(), &request, b"bad\nprofile").is_err());
    assert!(!root.path().join("arguments").exists());
}
